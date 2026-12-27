import type { Contract, ContractBillingMode, ContractTerminationCheck, ContractTerminationInvoice } from '../types';
import { toRuDate } from './dateUtils';
import { formatCurrencySmart } from './formatters';

export type ContractExecutionState = 'actual' | 'pending' | 'in_progress' | 'completed' | 'overrun';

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

export const hasOpenTerminationInstallments = (invoice: ContractTerminationInvoice) =>
  invoice.status !== 'Cancelled' && invoice.installments.some(item => item.outstandingAmount > 0);

// Only propose terms if the visible installments account for the entire confirmed balance.
export function installmentSettlementText(check: ContractTerminationCheck): string | undefined {
  const total = check.unpaidInvoiceAmount;
  if (!check.hasUnpaidInvoices || !check.invoices?.length || !total || total <= 0) return;
  const open = check.invoices.filter(invoice => invoice.status !== 'Cancelled' && invoice.outstandingAmount !== 0);
  if (!open.length || open.length !== check.unpaidInvoiceCount) return;
  const lines = [`Остаток задолженности составляет ${formatCurrencySmart(total).full}.`];
  let cents = 0;
  for (const invoice of open) {
    if (!invoice.outstandingAmount || invoice.needsVerification || invoice.installmentSuspension) return;
    const payments = invoice.installments.filter(item => item.outstandingAmount > 0);
    const amount = payments.reduce((sum, item) => sum + Math.round(item.outstandingAmount * 100), 0);
    if (!amount || amount !== Math.round(invoice.outstandingAmount * 100)) return;
    cents += amount;
    for (const item of payments) {
      const date = toRuDate(item.dueDate);
      if (!date || (item.status !== 'Pending' && item.status !== 'Overdue')) return;
      lines.push(`Срок оплаты ${date} — ${formatCurrencySmart(item.outstandingAmount).full}.`);
    }
  }
  if (!Number.isSafeInteger(cents) || cents !== Math.round(total * 100)) return;
  const text = lines.join('\n');
  return text.length <= 2000 ? text : undefined;
}

export function getContractEffectiveAmount(contract: Pick<Contract, 'billingMode' | 'amount' | 'invoiceAmountTotal'>): number | null {
  if (contract.billingMode === 'Actual') {
    return contract.invoiceAmountTotal ?? 0;
  }

  return contract.amount ?? null;
}

export function getContractExecutionMetrics(contract: Pick<Contract, 'billingMode' | 'amount' | 'invoiceAmountTotal'>): {
  state: ContractExecutionState;
  label: string;
  percent: number | null;
  delta: number | null;
} {
  if (contract.billingMode === 'Actual') {
    return {
      state: 'actual',
      label: 'По факту',
      percent: null,
      delta: null,
    };
  }

  const target = contract.amount ?? 0;
  const used = contract.invoiceAmountTotal ?? 0;

  if (target <= 0) {
    return {
      state: used > 0 ? 'overrun' : 'pending',
      label: used > 0 ? 'Сверх суммы' : 'Не начат',
      percent: null,
      delta: target - used,
    };
  }

  const percent = Math.round((used / target) * 1000) / 10;
  const delta = target - used;

  if (used <= 0) {
    return { state: 'pending', label: 'Не начат', percent: 0, delta };
  }

  if (used < target) {
    return { state: 'in_progress', label: 'В работе', percent, delta };
  }

  if (used === target) {
    return { state: 'completed', label: 'Исполнен', percent: 100, delta: 0 };
  }

  return { state: 'overrun', label: 'Превышен', percent, delta };
}

export function getContractReconciliationWarnings(
  contract: Pick<Contract, 'billingMode' | 'amount' | 'invoiceAmountTotal' | 'actAmountTotal'>,
  thresholdPercent = 5,
): ContractReconciliationWarning[] {
  if (contract.billingMode !== 'Fixed' || !contract.amount || contract.amount <= 0) {
    return [];
  }

  const target = contract.amount;
  return [
    buildReconciliationWarning('invoices', 'счетов', contract.invoiceAmountTotal ?? 0, target, thresholdPercent),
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
