import { useEffect, useRef, useState } from 'react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { apiService, type ContractTaskBillingMode } from '../../services/api';
import { isHttpErrorStatus } from '../../utils/errorUtils';
import type { TaskBillingBulkItemResult, TaskBillingBulkPreview, TaskBillingBulkPreviewItem, TaskBillingBulkReason, TaskJournalItem } from '../../utils/taskJournalStore';
import { SystemSelect } from '../ui/SystemSelect';
import { BILLING_REASONS, CONTRACT_BILLING_BLOCKS, taskBillingDecisionLabel, billingPreview, billingSummary, getBillingPreviewReason, hasTaskBillingContract, type BillingSnapshot, type BillingTarget } from './taskBulkBilling';

function LinkedInvoiceLookup({ taskId }: { taskId: number }) {
  const request = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [invoice, setInvoice] = useState<{ id: number; number: string } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const checkInvoice = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    try {
      const task = await apiService.getTaskJournalItem(taskId, { signal: controller.signal, cache: 'no-store' });
      if (controller.signal.aborted) return;
      if (task?.id !== taskId) throw new Error('Unexpected task');
      const id = task.billingInvoiceId;
      if (id == null) {
        setError('Связь со счётом снята. Обновите сведения перед повтором.');
        return;
      }
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Unexpected invoice ID');
      const result = await apiService.getInvoice(id, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (result?.id !== id || typeof result.number !== 'string') throw new Error('Unexpected invoice');
      setInvoice({ id, number: result.number.trim() });
    } catch (reason) {
      if (controller.signal.aborted) return;
      const unavailable = [401, 403, 404].some((status) => isHttpErrorStatus(reason, status));
      setError(unavailable ? 'Нет доступа к связанному счёту или он недоступен.' : 'Не удалось проверить связанный счёт. Попробуйте ещё раз.');
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setLoading(false);
      }
    }
  };

  return <div className="mt-1">
    {invoice ? (
      <a href={`/invoices/${invoice.id}`} target="_blank" rel="noopener noreferrer"
        className="inline-block text-sm font-medium text-blue-700 underline">
        {invoice.number ? `Открыть счёт №${invoice.number}` : 'Открыть связанный счёт'}
      </a>
    ) : (
      <button type="button" disabled={loading} onClick={() => void checkInvoice()}
        className="text-sm font-medium text-blue-700 underline disabled:opacity-50">
        {loading ? 'Проверяем счёт…' : 'Проверить связанный счёт'}
      </button>
    )}
    {error ? <p role="alert" className="text-xs text-amber-800">{error}</p> : null}
  </div>;
}

function describeInspection(row: TaskBillingBulkPreviewItem): string {
  if (row.outcome === 'eligible') return 'Подходит для смены учёта.';
  if (row.outcome === 'unchanged') return 'Уже установлен нужный учёт.';
  if (row.contractBlock) return CONTRACT_BILLING_BLOCKS[row.contractBlock];
  return row.reason ? BILLING_REASONS[row.reason] : '';
}

export function TaskBulkBillingDialog({ snapshot, outcomes, covered, reviewed, onReview, billingReason, onBillingReason, target, includeCompleted, policyReady, policyLoading, policyError, contractMode, allowContracts, onAllowContracts, onPolicyRetry, busy, attempted, error, scopeCurrent, refreshRequired, remaining, readyCount, readErrors, refreshedTaskIds, retryBlocks, confirmedInvoiceCount, invoiceAccessKey, canReplace, onTarget, onIncludeCompleted, inspection, inspectionError, inspecting, requirePreview, onInspect, onApply, onRefresh, onReconcile, onReviewContract, onIncludeContractsInRetry, onIncludeCompletedInRetry, onIncludeBoth, onContinueWithoutContracts, onReplace, onClose }: {
  snapshot: BillingSnapshot | null; outcomes: TaskBillingBulkItemResult[]; target: BillingTarget; includeCompleted: boolean;
  policyReady: boolean; policyLoading: boolean; policyError: string; contractMode: ContractTaskBillingMode; allowContracts: boolean;
  onAllowContracts: (value: boolean) => void; onPolicyRetry: () => void;
  busy: boolean; attempted: boolean; error: string; scopeCurrent: boolean; refreshRequired: boolean; remaining: number; readyCount: number; readErrors: Record<number, string>; canReplace: boolean;
  refreshedTaskIds: ReadonlySet<number> | null; retryBlocks: ReadonlyMap<number, TaskBillingBulkReason>; confirmedInvoiceCount: number; invoiceAccessKey?: string | null;
  reviewed: boolean; onReview?: (checked: boolean) => void;
  covered: boolean; billingReason: string; onBillingReason: (value: string) => void;
  onTarget: (value: BillingTarget, includeContracts: boolean, covered: boolean) => void; onIncludeCompleted: (value: boolean) => void;
  inspection: TaskBillingBulkPreview | null; inspectionError: string; inspecting: boolean; onInspect?: () => void;
  requirePreview?: boolean; onApply?: () => void; onReconcile?: (task: TaskJournalItem) => void; onRefresh: () => void; onReplace: () => void; onClose: () => void;
  onReviewContract?: (task: TaskJournalItem) => void;
  onIncludeContractsInRetry?: () => void;
  onIncludeCompletedInRetry?: () => void;
  onIncludeBoth?: () => void;
  onContinueWithoutContracts?: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const onKeyDown = useModalFocusTrap(container, true, onClose);
  const byId = new Map(outcomes.map((item) => [item.id, item]));
  const inspectedById = new Map(inspection?.items.map((item) => [item.id, item]));
  const eligible = inspection?.items.filter((item) => item.outcome === 'eligible').length ?? 0;
  const unchanged = inspection?.items.filter((item) => item.outcome === 'unchanged').length ?? 0;
  const classifyWithoutInvoice = requirePreview && target === 'internal';
  const showContractChoice = !requirePreview || allowContracts || Boolean(snapshot?.tasks.some(hasTaskBillingContract));
  const canChooseContract = policyReady && contractMode === 'allowFutureClassification';
  const chosenType = covered ? 'contractCovered' : target === 'internal' && allowContracts ? 'contractUnpaid' : target;
  const canRefresh = refreshRequired || Object.keys(readErrors).length > 0 || retryBlocks.size > 0
    || inspection?.items.some((item) => item.outcome === 'conflict');
  // The existing DialogProvider confirmation is z=2400; keep this caller below its portal.
  return <div className="fixed inset-0 z-[2300] flex items-center justify-center bg-slate-950/50 p-3">
    <div ref={container} role="dialog" aria-modal="true" aria-label="Массовая смена учёта задач" tabIndex={-1} onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); onKeyDown(event); }}
      className="max-h-[calc(100vh-1.5rem)] w-full max-w-2xl space-y-3 overflow-y-auto rounded-xl bg-white p-3 shadow-xl">
      <h3 className="text-lg font-bold">Массовая смена учёта задач</h3>
      {snapshot ? <>
        <p className="text-sm">Зафиксировано: {snapshot.tasks.length}. {snapshot.scopeLabel}. Изменение текущих фильтров не добавляет задачи в этот набор.</p>
        <label className="block text-sm">Новый тип учёта
          <SystemSelect aria-label="Новый тип учёта выбранных задач" value={chosenType} disabled={busy || attempted}
            onChange={(event) => {
              const value = event.target.value;
              onTarget(value === 'billable' ? 'billable' : 'internal', value === 'contractUnpaid' || value === 'contractCovered', value === 'contractCovered');
            }}>
            <option value="internal">Внутренняя (без договора)</option>
            {showContractChoice ? <option value="contractUnpaid" disabled={!canChooseContract}>Неоплачиваемая по договору</option> : null}
            {showContractChoice ? <option value="contractCovered" disabled={!canChooseContract}>Работа уже учтена в договоре</option> : null}
            <option value="billable">Платная</option>
          </SystemSelect>
        </label>
        {target === 'internal' ? <label className="block text-sm">Причина для истории задач{covered ? ' (обязательно)' : ' (по желанию)'}
          <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 focus:border-blue-600 focus:outline-blue-600" maxLength={300} value={billingReason} required={covered}
            disabled={busy || attempted} onChange={event => onBillingReason(event.target.value)} />
          {covered ? <span className="mt-1 block text-xs text-slate-600">После проверки отдельный счёт по выбранным договорным задачам не потребуется. Существующие документы сохранятся.</span> : null}
        </label> : null}
        {covered && onReview ? <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={reviewed} disabled={busy || !billingReason.trim()} onChange={event => onReview(event.target.checked)} />
          Как администратор подтверждаю сверку актов и оплат по договору. Учесть работу без отдельного счёта. Задачи со счётом или расчётом с исполнителем останутся без изменений.
        </label> : null}
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={includeCompleted} disabled={busy || attempted} onChange={(event) => onIncludeCompleted(event.target.checked)} />Также включить выбранные завершённые задачи без счёта</label>
        {policyLoading ? <p className="text-sm">Проверяем настройку учёта договорных задач…</p> : null}
        {policyError ? <p role="alert" className="text-sm text-rose-700">{policyError}</p> : null}
        {showContractChoice && (!requirePreview || target === 'billable') ? <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={allowContracts} disabled={busy || attempted || (!allowContracts && !canChooseContract)}
            onChange={(event) => onAllowContracts(event.target.checked)} />
          Также включить договорные задачи без счетов и выплат, сохранив договор и его сумму
        </label> : null}
        {onIncludeBoth ? (
          <button type="button" disabled={busy || !scopeCurrent || (!attempted && refreshRequired)} onClick={onIncludeBoth}
            className="rounded border border-blue-300 px-3 py-1.5 text-sm font-semibold text-blue-700 disabled:opacity-50">
            Включить договорные и завершённые задачи
          </button>
        ) : null}
        {classifyWithoutInvoice ? <div className="space-y-1 text-xs text-slate-600">
          {covered ? <p>Задачи без договора будут пропущены.</p>
            : <p>Разовые задачи станут внутренними. Для смены учёта дело не требуется.</p>}
          {showContractChoice ? <p>{allowContracts
            ? 'Допустимые договорные задачи станут неоплачиваемыми по договору. Договор, его сумма и прошлые начисления сохранятся.'
            : 'Чтобы включить договорные задачи, выберите «Неоплачиваемая по договору».'}
            {policyReady && !canChooseContract ? ' Смена договорного учёта выключена в настройках журнала задач.' : ''}</p> : null}
          <p>Сначала выполните проверку. Изменения применятся только после подтверждения.</p>
        </div> : <p className="text-xs text-slate-600">{policyReady && contractMode === 'allowFutureClassification' ? 'Договорные задачи включаются только по отдельной отметке выше. Меняется дальнейший учёт; договор, его сумма, способ расчёта и прежние начисления сохраняются. Задачи по фиксированной сумме не включаются в отдельный счёт.' : 'Включение договорных задач отключено или ещё не подтверждено.'} Задачи со счётом или созданной выплатой, завершённые задачи с выплатой по результату, отменённые и недоступные задачи будут пропущены. Договорные задачи также пропускаются, если предусмотрена выплата исполнителю или её расчёт требует отдельной проверки. Суммы, счета, выплаты, статус, результат и файлы не меняются. Предварительная оценка ниже не гарантирует изменение.</p>}
        {!scopeCurrent ? <p role="alert" className="text-sm text-amber-800">Изменилась страница, компания или право редактирования. Отправка исходного набора заблокирована. Вернитесь к исходной области либо явно замените выбор.</p> : null}
        {outcomes.length ? <p role="status" className="text-sm font-semibold">{billingSummary(outcomes)}</p> : null}
        {inspection ? <p role="status" className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-slate-900">
          {refreshRequired ? 'Предыдущая проверка. ' : ''}Проверено {inspection.requested}. Можно изменить {eligible}. Уже с нужным учётом {unchanged}. С ограничениями {inspection.requested - eligible - unchanged}. При сохранении сервер проверит задачи заново.
        </p> : null}
        {requirePreview && !inspection && !attempted && !inspecting && !inspectionError ? (
          <p className="text-sm text-slate-600">Выполните проверку, чтобы увидеть, какие задачи можно перевести.</p>
        ) : null}
        {inspectionError ? <p role="alert" className="text-sm text-rose-700">{inspectionError}</p> : null}
        {refreshRequired ? <p className="text-sm">{attempted
          ? `Перед повтором оставшихся ${remaining} задач обновите их сведения. Уже изменённые и совпадающие строки повторно не отправляются.`
          : 'Обновите сведения выбранных задач перед новой проверкой.'}</p> : null}
        {!refreshRequired && refreshedTaskIds ? <p className="text-sm">
          {attempted ? 'Готово к повтору после свежего чтения' : 'Готово к отправке после обновления'}: {readyCount}. Сервер повторно проверит каждую задачу.
        </p> : null}
        {confirmedInvoiceCount > 0 ? <p className="text-sm text-slate-700">Со счётом, вне повтора: {confirmedInvoiceCount}.</p> : null}
        {retryBlocks.size > confirmedInvoiceCount ? <p className="text-sm text-slate-700">Другие ограничения, вне повтора: {retryBlocks.size - confirmedInvoiceCount}.</p> : null}
        <ul aria-label="Построчный итог смены учёта" className="max-h-64 space-y-2 overflow-y-auto text-sm">
          {snapshot.tasks.map((task) => {
            const item = byId.get(task.id);
            const inspected = inspectedById.get(task.id);
            const refreshed = refreshedTaskIds?.has(task.id);
            const invoiceLinked = inspected ? inspected.reason === 'invoiced'
              : (refreshed || !item) ? task.billingInvoiceId != null : item.reason === 'invoiced';
            const retryReason = retryBlocks.get(task.id);
            const contractDetail = item?.contractBlock ? CONTRACT_BILLING_BLOCKS[item.contractBlock] : undefined;
            const contractReviewStillApplies = (item?.contractBlock === 'reviewRequired' || item?.contractBlock === 'financialHistory')
              && (!retryReason || retryReason === 'contractual');
            const contractBlock = inspected ? inspected.contractBlock
              : !retryReason || retryReason === 'contractual' ? item?.contractBlock : undefined;
            const review = inspected ?? item;
            const needsContractReview = contractBlock === 'reviewRequired';
            const needsFinancialReview = contractBlock === 'financialHistory';
            const canOpenReview = scopeCurrent && !busy && !readErrors[task.id];
            const canOpenClientReview = (needsContractReview || needsFinancialReview)
              && task.billingStatus === 'unbilled' && Boolean(task.clientId) !== Boolean(task.legalEntityId);
            const openClientReview = needsContractReview ? onReviewContract : onReconcile;
            const contractNextStep = policyReady && !canChooseContract
              ? 'Смена договорного учёта выключена. Обратитесь к администратору журнала задач.'
              : 'Выберите «Неоплачиваемая по договору» в поле «Новый тип учёта» и повторите проверку.';
            const isExcludedContract = (inspected ? inspected.contractBlock : item?.contractBlock) === 'notIncluded';
            const decision = taskBillingDecisionLabel(task, target);
            const details = classifyWithoutInvoice && isExcludedContract ? contractNextStep
              : inspected?.outcome === 'eligible' && requirePreview ? `Можно перевести → «${decision}».`
                : inspected ? describeInspection(inspected) : refreshed
              ? contractReviewStillApplies ? contractDetail : retryReason ? BILLING_REASONS[retryReason] : 'Готова к повторной проверке.'
              : !item ? billingPreview(task, target, includeCompleted, policyReady && allowContracts ? contractMode : 'retainContractTasks')
                : item.outcome === 'updated' ? (requirePreview ? `Учёт изменён → «${decision}».` : 'Учёт изменён.')
                  : item.outcome === 'unchanged' ? 'Уже установлен нужный учёт.'
                  : contractDetail ?? (item.reason ? BILLING_REASONS[item.reason] : 'Не изменена; причина не указана.');
            return <li key={task.id} className="rounded border border-slate-200 p-2"><span className="font-semibold">#{task.id} · {task.title}</span>
              {!inspected && !item && classifyWithoutInvoice && !allowContracts && getBillingPreviewReason(task, target, includeCompleted) === 'contractual'
                ? <div>{contractNextStep}</div>
                : <div>{(needsContractReview || needsFinancialReview) && canOpenReview && review?.contractDetail
                  ? review.contractDetail : details}</div>}
              {(needsContractReview || needsFinancialReview) && canOpenReview && review ? (
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm">
                {review.reviewContractId && review.reviewContractId === task.billingContractId ?
                  <a href={`/contracts/${review.reviewContractId}`} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">Открыть договор</a> : null}
                {invoiceAccessKey && review.reviewInvoiceId && review.reviewContractId === task.billingContractId ?
                  <a href={`/invoices/${review.reviewInvoiceId}`} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">
                    {review.reviewInvoiceNumber ? `Открыть счёт №${review.reviewInvoiceNumber}` : 'Открыть счёт'}
                  </a> : null}
              </div>
            ) : null}
            {invoiceAccessKey && invoiceLinked && canOpenReview ? (
                <LinkedInvoiceLookup key={JSON.stringify([invoiceAccessKey, task.updatedAt, task.billingInvoiceId])} taskId={task.id} />
              ) : null}
              {needsContractReview && canOpenReview ? (
                <div className="mt-1 text-sm">
                  <p>В карточке задачи проверьте, какой договор указан и совпадают ли клиент и дело. Если договор недоступен, передайте номер задачи сотруднику с доступом.</p>
                  <a href={`/tasks/${task.id}`} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline">
                    Открыть задачу
                  </a>
                </div>
              ) : null}
              {canOpenReview && ((invoiceLinked && !invoiceAccessKey)
                || (needsFinancialReview && (!canOpenClientReview || !openClientReview || !invoiceAccessKey))) ? (
                <p className="mt-1 text-sm text-slate-600">{!invoiceAccessKey
                  ? 'Передайте номер задачи сотруднику с доступом к счетам.'
                  : 'Откройте карточку задачи и проверьте контрагента и вид договора.'}
                  {invoiceAccessKey ? <a href={`/tasks/${task.id}`} target="_blank" rel="noopener noreferrer"
                    className="ml-1 font-medium text-blue-700 underline">Открыть задачу</a> : null}
                </p>
              ) : null}
              {canOpenClientReview && openClientReview && invoiceAccessKey && canOpenReview ? (
                <button type="button" onClick={() => openClientReview(task)} className="mt-1 text-sm font-medium text-blue-700 underline">
                  {needsContractReview ? 'Открыть сверку по клиенту' : 'Сверить с существующим счётом'}
                </button>
              ) : null}
              {readErrors[task.id] ? <div className="text-xs text-amber-800">Обновление перед повтором: {readErrors[task.id]}</div> : null}
            </li>;
          })}
        </ul>
      </> : null}
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={busy} onClick={onClose} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Закрыть</button>
        <button type="button" disabled={busy || !canReplace} onClick={onReplace} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Новый выбор с текущей страницы</button>
        {snapshot && !policyLoading && !policyReady ? <button type="button" disabled={busy || !scopeCurrent} onClick={onPolicyRetry} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Повторить проверку настройки</button> : null}
        {snapshot && onIncludeContractsInRetry ? <button type="button" disabled={busy || !scopeCurrent} onClick={onIncludeContractsInRetry} className="rounded border border-blue-300 px-3 py-1.5 text-sm font-semibold text-blue-700 disabled:opacity-50">Включить договорные задачи и обновить</button> : null}
        {snapshot && onIncludeCompletedInRetry ? <button type="button" disabled={busy || !scopeCurrent} onClick={onIncludeCompletedInRetry} className="rounded border border-blue-300 px-3 py-1.5 text-sm font-semibold text-blue-700 disabled:opacity-50">Включить завершённые задачи и обновить</button> : null}
        {snapshot && onContinueWithoutContracts ? <button type="button" disabled={busy || !scopeCurrent} onClick={onContinueWithoutContracts} className="rounded border border-blue-300 px-3 py-1.5 text-sm font-semibold text-blue-700 disabled:opacity-50">Продолжить без договорных задач</button> : null}
        {canRefresh ? <button type="button" disabled={busy || !scopeCurrent || !remaining} onClick={onRefresh} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">
          {attempted ? 'Обновить оставшиеся задачи' : 'Обновить выбранные задачи'}
        </button> : null}
        {snapshot && (onInspect || inspecting || covered) ? <button type="button" disabled={busy || !onInspect} onClick={onInspect} className="rounded border px-3 py-1.5 text-sm font-semibold text-blue-700 disabled:opacity-50">
          {inspecting ? 'Проверяем задачи…' : 'Проверить без изменения'}
        </button> : null}
        <button type="button" disabled={busy || !onApply} onClick={onApply} className="rounded bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Ожидание операции…' : attempted ? 'Подтвердить повтор оставшихся' : 'Изменить учёт'}</button>
      </div>
    </div>
  </div>;
}
