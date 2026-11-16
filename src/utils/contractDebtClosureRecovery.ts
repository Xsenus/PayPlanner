import { captureAuthSessionIdentity } from '../services/authService';

export type DebtClosureInstallmentEvidence = {
  id: number;
  dueDate: string;
  paidCents: number;
  outstandingAfterCents: number;
  balance?: { amountCents: number; cancelledCents: number; closesCents: number };
};

export type DebtClosureRecovery = {
  attemptId: string;
  evidence: {
    invoiceId: number; requested: number; outstandingBefore: number; paidBefore: number; cancelledBefore: number;
    installments?: DebtClosureInstallmentEvidence[];
  };
  scope: 'DirectInvoiceRemainder' | 'InstallmentRemainders' | 'UnpaidInstallmentsOnly';
  partial: boolean;
};

export function contractDebtClosureRecoveryKey(contractId: number): string | null {
  try {
    const { authenticated, actor, epoch } = captureAuthSessionIdentity();
    return authenticated && actor && epoch && Number.isSafeInteger(contractId) && contractId > 0
      ? `pp.contract-debt-closure.v1:${JSON.stringify([actor, epoch, contractId])}` : null;
  } catch {
    return null;
  }
}

export function readDebtClosureRecovery(key: string | null): DebtClosureRecovery | null {
  if (!key) return null;
  try {
    const item = JSON.parse(sessionStorage.getItem(key) ?? 'null') as DebtClosureRecovery | null;
    if (!item || typeof item.attemptId !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(item.attemptId)
      || typeof item.partial !== 'boolean'
      || !['DirectInvoiceRemainder', 'InstallmentRemainders', 'UnpaidInstallmentsOnly'].includes(item.scope)) return null;
    const evidence = item.evidence;
    if (!evidence || !Number.isSafeInteger(evidence.invoiceId) || evidence.invoiceId <= 0
      || ![evidence.requested, evidence.outstandingBefore, evidence.paidBefore, evidence.cancelledBefore]
        .every(amount => Number.isFinite(amount) && amount >= 0 && Number.isSafeInteger(Math.round(amount * 100)))
      || evidence.requested <= 0 || evidence.requested > evidence.outstandingBefore) return null;
    return item;
  } catch {
    return null;
  }
}

export function writeDebtClosureRecovery(key: string | null, recovery: DebtClosureRecovery): boolean {
  if (!key) return true;
  try {
    if (readDebtClosureRecovery(key)) return false;
    sessionStorage.setItem(key, JSON.stringify(recovery));
  } catch {
    // The open contract still keeps its in-memory verification state.
  }
  return true;
}

export function clearDebtClosureRecovery(key: string | null, attemptId: string) {
  if (!key || readDebtClosureRecovery(key)?.attemptId !== attemptId) return;
  try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
}
