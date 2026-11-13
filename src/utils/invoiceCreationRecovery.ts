import { captureAuthSessionIdentity } from '../services/authService';

const prefix = 'pp.invoice-creation.v1:';

export function getInvoiceCreationScope(): string | null {
  try {
    const { epoch, actor, authenticated } = captureAuthSessionIdentity();
    if (!authenticated || !epoch || !actor) return null;
    const [, userId] = JSON.parse(actor) as [string, string];
    return /^[1-9]\d*$/.test(userId) ? `${prefix}${userId}:${epoch}:` : null;
  } catch {
    return null;
  }
}

export function readPendingInvoiceCreations(scope: string | null): string[] {
  if (!scope) return [];
  try {
    return Object.keys(sessionStorage)
      .filter(key => key.startsWith(scope))
      .map(key => key.slice(scope.length))
      .filter(id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
  } catch {
    return [];
  }
}

export function setPendingInvoiceCreation(scope: string | null, requestId: string, pending: boolean) {
  if (!scope) return;
  try {
    if (pending) sessionStorage.setItem(scope + requestId, '1');
    else sessionStorage.removeItem(scope + requestId);
  } catch {
    // The open editor can still retry with its original identifier.
  }
}
