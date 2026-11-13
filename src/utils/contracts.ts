import type { Contract, ContractBillingMode, ContractCounterpartyRole, ContractStatus } from '../types';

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
