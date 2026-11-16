import type { Contract, ContractBillingMode, ContractCounterpartyRole, ContractStatus, ContractTerminationCheck } from '../types';
import { exactMoneyCents } from './lineItemMoney';

const validReviewCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const validReviewId = (value: number) => Number.isSafeInteger(value) && value > 0;
const validReviewMoney = (value: number) => {
  const cents = typeof value === 'number' ? exactMoneyCents(value) : null;
  return cents !== null && Number.isSafeInteger(Number(cents));
};
const validReviewAmount = (value: number) => validReviewMoney(value) && value >= 0;
const validReviewDirection = (value: string) => value === 'Income' || value === 'Expense';
const validReviewVersion = (value: string | null | undefined) => value == null
  || (typeof value === 'string' && value.trim().length > 0);

function validReviewRows<T extends { id: number }>(rows: T[] | undefined, validate: (row: T) => boolean) {
  return rows === undefined || (Array.isArray(rows)
    && rows.every(row => row != null && validReviewId(row.id) && validate(row))
    && new Set(rows.map(row => row.id)).size === rows.length);
}

export function validateContractTerminationCheck(check: ContractTerminationCheck, contractId: number) {
  const readable = check != null && typeof check.hasUnpaidInvoices === 'boolean'
    && validReviewCount(check.unpaidInvoiceCount) && validReviewAmount(check.unpaidInvoiceAmount)
    && (check.hasUnpaidInvoices || (check.unpaidInvoiceCount === 0 && check.unpaidInvoiceAmount === 0))
    && (check.invoiceCount === undefined || (validReviewCount(check.invoiceCount) && check.unpaidInvoiceCount <= check.invoiceCount))
    && validReviewVersion(check.settlementVersion) && validReviewVersion(check.financialReviewVersion)
    && [check.hasStandalonePayments, check.hasStandaloneOutstanding, check.hasRestrictedStandalonePayments,
      check.requiresSettlementReconciliation].every(value => value === undefined || typeof value === 'boolean')
    && validReviewRows(check.invoices, invoice => validReviewDirection(invoice.direction)
      && (invoice.number == null || typeof invoice.number === 'string')
      && typeof invoice.ownershipConfirmed === 'boolean' && validReviewAmount(invoice.paid) && validReviewAmount(invoice.outstanding)
      && validReviewMoney(invoice.amount)
      && [invoice.cancelledOutstanding, invoice.cancellableInstallmentAmount, invoice.closableDirectOutstanding,
        invoice.closableInstallmentOutstanding].every(value => value === undefined || validReviewAmount(value))
      && validReviewVersion(invoice.installmentCancellationVersion)
      && validReviewRows(invoice.installments, installment => typeof installment.dueDate === 'string'
        && validReviewMoney(installment.amount) && validReviewAmount(installment.paid)
        && validReviewAmount(installment.outstanding) && validReviewAmount(installment.cancelledAmount)
        && (installment.hasReceivedMoney === undefined || typeof installment.hasReceivedMoney === 'boolean')))
    && validReviewRows(check.standalonePayments, payment => validReviewDirection(payment.direction)
      && (payment.reference == null || typeof payment.reference === 'string')
      && typeof payment.dueDate === 'string' && (payment.lastPaidDate == null || typeof payment.lastPaidDate === 'string')
      && validReviewAmount(payment.paid) && validReviewAmount(payment.outstanding)
      && (payment.requiresInvoiceLinkReview === undefined || typeof payment.requiresInvoiceLinkReview === 'boolean')
      && (payment.referencedInvoice == null || (validReviewId(payment.referencedInvoice.id) && validReviewDirection(payment.referencedInvoice.direction))));

  // Older endpoints omit the identity and some detail fields. Once identity is present,
  // require the full review envelope returned by the current endpoint.
  const invoices = check?.invoices;
  const fullReview = readable && (check.contractId === undefined || (check.contractId === contractId
    && check.financialReviewVersion != null && typeof check.contractStatus === 'string' && check.contractStatus.trim().length > 0
    && check.invoiceCount !== undefined && Array.isArray(invoices) && invoices.length <= check.invoiceCount
    && (invoices.length < check.invoiceCount || check.hasUnpaidInvoices === (check.unpaidInvoiceCount > 0))
    && Array.isArray(check.standalonePayments)
    && invoices.filter(invoice => invoice.outstanding > 0).length === check.unpaidInvoiceCount
    && invoices.reduce((total, invoice) => total + exactMoneyCents(invoice.outstanding)!, 0n)
      === exactMoneyCents(check.unpaidInvoiceAmount)));
  if (!fullReview) throw new Error('Не удалось подтвердить сведения о счетах и платежах договора. Повторите проверку.');
  return check;
}

export type ContractActivityDate = 'signed' | 'terminated';
export type ContractCounterpartyFilter = ContractCounterpartyRole | 'Unspecified';
export type ContractJournalFilters = {
  from?: string;
  to?: string;
  status?: ContractStatus;
  dateBasis?: ContractActivityDate;
  counterpartyRole?: ContractCounterpartyFilter;
};

export const CONTRACT_COUNTERPARTY_ROLE_LABELS: Record<ContractCounterpartyFilter, string> = {
  Client: 'Клиент',
  Supplier: 'Поставщик',
  Unspecified: 'Не указана',
};

export const DEFAULT_CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  Draft: 'Черновик',
  NotSigned: 'Не подписан',
  RequiresClientSignature: 'Требуется подпись клиента',
  OnApproval: 'На согласовании',
  Approved: 'Согласован',
  ApprovalRejected: 'Отказ в согласовании',
  NeedsCorrection: 'Требует исправления',
  OnSigning: 'На подписании',
  Concluded: 'Подписан клиентом',
  Terminated: 'Расторгнут',
  Cancelled: 'Аннулирован',
};

export type ContractReconciliationKind = 'invoices' | 'acts';

export type ContractReconciliationWarning = {
  kind: ContractReconciliationKind;
  label: string;
  amount: number;
  difference: number;
  percent: number;
};

export function getContractBillingModeLabel(mode: ContractBillingMode): string {
  return mode === 'Actual' ? 'Оплата по факту' : 'Фиксированная сумма';
}

export function getContractEffectiveAmount(contract: Pick<Contract, 'billingMode' | 'amount' | 'invoiceAmountTotal'>): number | null {
  if (contract.billingMode === 'Actual') {
    return contract.invoiceAmountTotal ?? 0;
  }

  return contract.amount ?? null;
}

export function getContractInvoicingMetrics(contract: Pick<Contract, 'billingMode' | 'amount' | 'activeIncomeInvoiceAmountTotal'>): {
  label: string;
  percent: number | null;
  delta: number | null;
} {
  if (contract.billingMode === 'Actual') {
    return {
      label: 'Оплата по факту',
      percent: null,
      delta: null,
    };
  }

  const target = contract.amount ?? 0;
  if (target <= 0) {
    return {
      label: 'Сумма договора не задана',
      percent: null,
      delta: null,
    };
  }

  const used = contract.activeIncomeInvoiceAmountTotal;
  if (used == null) {
    return { label: 'Сумма выставленных счетов недоступна', percent: null, delta: null };
  }

  const percent = Math.round((used / target) * 1000) / 10;
  const delta = target - used;

  if (used <= 0) {
    return { label: 'Счета ещё не выставлены', percent: 0, delta };
  }

  if (used < target) {
    return { label: 'Выставлена часть суммы', percent, delta };
  }

  if (used === target) {
    return { label: 'Выставлена вся сумма', percent: 100, delta: 0 };
  }

  return { label: 'Выставлено сверх суммы', percent, delta };
}

export function getContractReconciliationWarnings(
  contract: Pick<Contract, 'billingMode' | 'amount' | 'activeIncomeInvoiceAmountTotal' | 'actAmountTotal'>,
  thresholdPercent = 5,
): ContractReconciliationWarning[] {
  if (contract.billingMode !== 'Fixed' || !contract.amount || contract.amount <= 0) {
    return [];
  }

  const target = contract.amount;
  const activeIncomeTotal = contract.activeIncomeInvoiceAmountTotal;
  return [
    activeIncomeTotal == null
      ? null
      : buildReconciliationWarning('invoices', 'действующих доходных счетов', activeIncomeTotal, target, thresholdPercent),
    buildReconciliationWarning('acts', 'актов', contract.actAmountTotal ?? 0, target, thresholdPercent),
  ].filter((warning): warning is ContractReconciliationWarning => warning !== null);
}

function buildReconciliationWarning(
  kind: ContractReconciliationKind,
  entityLabel: string,
  amount: number,
  target: number,
  thresholdPercent: number,
): ContractReconciliationWarning | null {
  const difference = amount - target;
  const percent = Math.round((Math.abs(difference) / target) * 1000) / 10;
  if (percent <= thresholdPercent) {
    return null;
  }

  const direction = difference > 0 ? 'выше' : 'ниже';
  return {
    kind,
    label: `Сумма ${entityLabel} ${direction} суммы договора на ${percent}%`,
    amount,
    difference,
    percent,
  };
}
