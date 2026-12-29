import type { ContractTaskBillingMode } from '../../services/api';
import type { TaskBillingBulkItemResult, TaskBillingBulkPreview, TaskBillingBulkPreviewItem, TaskBillingBulkReason, TaskBillingBulkResult, TaskJournalItem } from '../../utils/taskJournalStore';

export type BillingTarget = 'billable' | 'internal';
export type BillingSnapshot = { scopeKey: string; scopeLabel: string; tasks: TaskJournalItem[] };

export const BILLING_REASONS: Record<TaskBillingBulkReason, string> = {
  notAvailable: 'Задача недоступна.', forbidden: 'Недостаточно прав на изменение задачи.',
  invoiced: 'Есть связанный счёт. Исправление выполняется в финансовом разделе.',
  paid: 'Есть фактическая выплата. Учёт защищён.',
  contractorPaymentProtected: 'Выплата исполнителю или её расчёт требуют отдельной проверки. Учёт защищён.',
  contractual: 'Договорной учёт не входит в эту операцию.',
  unsupportedStatus: 'Этот статус не поддерживает массовую смену учёта.',
  cancelled: 'Отменённая задача не изменяется.',
  completedExcluded: 'Завершённая задача не включена в выбранный режим.',
  unknownClassification: 'Текущий тип учёта требует отдельного разбора.',
  clientCaseRequired: 'Для платной задачи нужны клиент и дело.',
  versionConflict: 'Задача изменилась. Сначала обновите сведения и подтвердите заново.',
};

export function isCaseFreeTaskGroup(tasks: TaskJournalItem[], enabled = true): boolean {
  const first = tasks[0];
  return Boolean(enabled && first?.billingContractId && Boolean(first.clientId) !== Boolean(first.legalEntityId)
    && tasks.every(task => !task.clientCaseId && task.billingStatus === 'unbilled' && task.status !== 'cancelled'
      && !task.billingInvoiceId && task.billingMode === 'Actual' && task.billingContractId === first.billingContractId
      && (task.clientId ?? null) === (first.clientId ?? null) && (task.legalEntityId ?? null) === (first.legalEntityId ?? null)));
}

export const hasTaskBillingContract = (task: TaskJournalItem) => task.billingContractId != null || Boolean(task.billingMode);

export function taskBillingDecisionLabel(task: TaskJournalItem, target: BillingTarget): string {
  if (target === 'billable') return 'Платная';
  return hasTaskBillingContract(task) ? 'Неоплачиваемая по договору' : 'Внутренняя';
}

export const CONTRACT_BILLING_BLOCKS: Record<NonNullable<TaskBillingBulkItemResult['contractBlock']>, string> = {
  notIncluded: 'Договорные задачи не были включены в эту попытку.',
  policyDisabled: 'Настройка администратора запретила смену учёта договорных задач.',
  reviewRequired: 'Перед сменой учёта нужна отдельная проверка договора и его связи с задачей.',
  financialHistory: 'По договору есть счёт, оплата или акт без однозначной привязки к этой работе. Сверьте состав существующего счёта перед сменой учёта.',
};

export function freezeBillingSelection(tasks: TaskJournalItem[], scopeKey: string, scopeLabel: string): BillingSnapshot {
  if (!tasks.length || tasks.length > 500 || tasks.some((task) => !Number.isSafeInteger(task.id) || task.id <= 0
    || (task.updatedAt != null && typeof task.updatedAt !== 'string'))) {
    throw new Error('Выберите от 1 до 500 задач на текущей странице.');
  }
  const unique = new Map<number, TaskJournalItem>();
  for (const task of tasks) {
    const previous = unique.get(task.id);
    if (previous && (previous.updatedAt ?? null) !== (task.updatedAt ?? null)) {
      throw new Error('В выбранных строках обнаружены разные версии одной задачи. Обновите список и повторите выбор.');
    }
    unique.set(task.id, { ...task, updatedAt: task.updatedAt ?? null });
  }
  return { scopeKey, scopeLabel, tasks: [...unique.values()] };
}

export function billingPayload(tasks: TaskJournalItem[], target: BillingTarget, includeCompleted: boolean, allowContractClassification = false, billingReason = '', coveredByContract = false, confirmedContractReview = false) {
  const fixed = freezeBillingSelection(tasks, '', '').tasks;
  return {
    ids: fixed.map((task) => task.id), billingClassification: target, includeCompleted,
    // Never parse/format these strings: API concurrency tokens can contain seven fractional digits.
    expectedUpdatedAtById: Object.fromEntries(fixed.map((task) => [String(task.id), task.updatedAt ?? null])),
    ...(billingReason.trim() ? { billingReason: billingReason.trim() } : {}),
    ...(coveredByContract ? { coveredByContract: true } : {}),
    ...(coveredByContract && confirmedContractReview ? { confirmedContractReview: true } : {}),
    ...(allowContractClassification === true ? { allowContractClassification: true } : {}),
  };
}

export function getBillingPreviewReason(task: TaskJournalItem, target: BillingTarget, includeCompleted: boolean, contractMode: ContractTaskBillingMode = 'retainContractTasks'): TaskBillingBulkReason | null {
  const status = typeof task.status === 'string' ? task.status.toLowerCase() : '';
  if (task.billingInvoiceId != null) return 'invoiced';
  if (task.contractorPaymentId != null || task.contractorPaymentStatus) return 'contractorPaymentProtected';
  // Updating a completed result-triggered task also shifts delayed payout backfill, even before a payment exists.
  if (status === 'done' && task.contractorPaymentEnabled && task.contractorPaymentOnResult) return 'contractorPaymentProtected';
  if (hasTaskBillingContract(task)) {
    // Inactive zero defaults are not an obligation; nonzero/malformed saved configuration stays protected.
    if (task.contractorPaymentEnabled || task.contractorPaymentOnResult
      || (task.contractorPaymentAmount != null && task.contractorPaymentAmount !== 0)
      || task.contractorPaymentDueDate != null
      || (task.contractorPaymentResultDelayDays != null && task.contractorPaymentResultDelayDays !== 0)) return 'contractorPaymentProtected';
    if (contractMode !== 'allowFutureClassification' || !Number.isSafeInteger(task.billingContractId)
      || Number(task.billingContractId) <= 0 || !['Fixed', 'Actual'].includes(task.billingMode ?? '')) return 'contractual';
  }
  if (status === 'cancelled') return 'cancelled';
  if (status === 'done' && !includeCompleted) return 'completedExcluded';
  if (!['new', 'inprogress', 'waiting', 'onapproval', 'approved', 'revision', 'overdueapproval', 'done'].includes(status)) return 'unsupportedStatus';
  if (task.clientBillingClassification && !['legacy', 'billable', 'internal'].includes(task.clientBillingClassification)) return 'unknownClassification';
  if (target === 'billable' && (!task.clientCaseId || Boolean(task.clientId) === Boolean(task.legalEntityId))) return 'clientCaseRequired';
  return null;
}

export function billingPreview(task: TaskJournalItem, target: BillingTarget, includeCompleted: boolean, contractMode: ContractTaskBillingMode = 'retainContractTasks'): string {
  const reason = getBillingPreviewReason(task, target, includeCompleted, contractMode);
  return reason ? BILLING_REASONS[reason] : 'Предварительно подходит; окончательное решение принимает сервер.';
}

/** Fail closed: HTTP 200 is insufficient evidence of a complete, internally consistent outcome. */
export function checkedBillingResult(value: unknown, ids: number[]): TaskBillingBulkResult {
  const result = value as TaskBillingBulkResult | null;
  const invalid = () => { throw new Error('Сервер вернул неподтверждённый итог. Обновите сведения перед повтором.'); };
  if (!result || !Array.isArray(result.items) || result.items.length !== ids.length
    || !['requested', 'updated', 'unchanged', 'skipped', 'conflicted'].every((key) => Number.isSafeInteger(result[key as keyof TaskBillingBulkResult])
      && Number(result[key as keyof TaskBillingBulkResult]) >= 0) || result.requested !== ids.length) return invalid();
  const items = checkedBillingRows(result.items, ids, ['updated', 'unchanged', 'skipped', 'conflict'], invalid);
  const counts = { updated: 0, unchanged: 0, skipped: 0, conflict: 0 };
  for (const item of items) counts[item.outcome] += 1;
  if (counts.updated !== result.updated || counts.unchanged !== result.unchanged
    || counts.skipped !== result.skipped || counts.conflict !== result.conflicted) return invalid();
  return { requested: result.requested, updated: result.updated, unchanged: result.unchanged,
    skipped: result.skipped, conflicted: result.conflicted, items };
}

export function checkedBillingPreview(value: unknown, ids: number[]): TaskBillingBulkPreview {
  const result = value as TaskBillingBulkPreview | null;
  const invalid = () => { throw new Error('Сервер вернул неполную предварительную проверку.'); };
  if (!result || !Array.isArray(result.items) || result.requested !== ids.length || result.items.length !== ids.length) return invalid();
  return { requested: result.requested, items: checkedBillingRows(result.items, ids, ['eligible', 'unchanged', 'skipped', 'conflict'], invalid) };
}

type BillingOutcome = TaskBillingBulkItemResult['outcome'] | TaskBillingBulkPreviewItem['outcome'];
type BillingRow<Outcome extends BillingOutcome> = Omit<TaskBillingBulkItemResult, 'outcome'> & { outcome: Outcome };

function checkedBillingRows<Outcome extends BillingOutcome>(
  rows: BillingRow<Outcome>[], ids: number[], outcomes: readonly Outcome[], invalid: () => never,
): BillingRow<Outcome>[] {
  const expected = new Set(ids);
  const items = rows.map((item) => {
    if (!item || !expected.delete(item.id) || !outcomes.includes(item.outcome)) return invalid();
    const successful = item.outcome === 'updated' || item.outcome === 'unchanged' || item.outcome === 'eligible';
    // The API omits nullable JSON properties. Explicit undefined cannot come from JSON and is not omission.
    const reason = Object.hasOwn(item, 'reason') ? item.reason : successful ? null : undefined;
    const updatedAt = Object.hasOwn(item, 'updatedAt') ? item.updatedAt : null;
    if (reason === undefined || (reason !== null && (typeof reason !== 'string' || !Object.hasOwn(BILLING_REASONS, reason)))
      || (!successful && reason === null) || (successful && reason !== null)
      || (updatedAt !== null && !isBillingUtcToken(updatedAt))
      || (item.outcome === 'updated' && updatedAt === null)
      || (item.outcome === 'conflict' && reason !== 'versionConflict')
      || (reason === 'versionConflict' && item.outcome !== 'conflict')
      || (reason === 'notAvailable' && updatedAt !== null)) return invalid();
    const contractBlock = reason === 'contractual' && typeof item.contractBlock === 'string'
      && Object.hasOwn(CONTRACT_BILLING_BLOCKS, item.contractBlock) ? item.contractBlock : undefined;
    const review = contractBlock === 'reviewRequired' || contractBlock === 'financialHistory';
    const contract = review && Number.isSafeInteger(item.reviewContractId) && (item.reviewContractId ?? 0) > 0;
    const invoice = contract && contractBlock === 'financialHistory' && Number.isSafeInteger(item.reviewInvoiceId)
      && (item.reviewInvoiceId ?? 0) > 0;
    return { id: item.id, outcome: item.outcome, reason, updatedAt, ...(contractBlock ? { contractBlock } : {}),
      ...(review && typeof item.contractDetail === 'string' ? { contractDetail: item.contractDetail } : {}),
      ...(contract ? { reviewContractId: item.reviewContractId } : {}),
      ...(invoice ? { reviewInvoiceId: item.reviewInvoiceId,
        reviewInvoiceNumber: typeof item.reviewInvoiceNumber === 'string' ? item.reviewInvoiceNumber : '' } : {}),
    };
  });
  if (expected.size) return invalid();
  return items;
}

function isBillingUtcToken(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,7})?Z$/.exec(value);
  if (!parts || Number(parts[1]) < 1) return false;
  // Validate the calendar without formatting or replacing the original concurrency token.
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(),
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()].every((part, index) => part === Number(parts[index + 1]));
}

export function billingSummary(items: TaskBillingBulkItemResult[]): string {
  const count = (outcome: TaskBillingBulkItemResult['outcome']) => items.filter((item) => item.outcome === outcome).length;
  return `Изменено: ${count('updated')}. Уже установлен нужный учёт: ${count('unchanged')}. Пропущено: ${count('skipped')}. Конфликтов: ${count('conflict')}.`;
}
