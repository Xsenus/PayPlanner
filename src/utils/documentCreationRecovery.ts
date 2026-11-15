import { captureAuthSessionIdentity, type AuthSessionIdentity } from '../services/authService';

const requestIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function getDocumentCreationScope(kind: 'invoice' | 'contract' | 'act' | 'cash-order', session: AuthSessionIdentity = captureAuthSessionIdentity()): string | null {
  try {
    const { epoch, actor, authenticated } = session;
    if (!authenticated || !epoch || !actor) return null;
    const [, userId] = JSON.parse(actor) as [string, string];
    return /^[1-9]\d*$/.test(userId) ? `pp.${kind}-creation.v1:${userId}:${epoch}:` : null;
  } catch {
    return null;
  }
}

export function readPendingDocumentCreations(scope: string | null): string[] {
  if (!scope) return [];
  try {
    return Object.keys(sessionStorage)
      .filter(key => key.startsWith(scope))
      .map(key => key.slice(scope.length))
      .filter(id => requestIdPattern.test(id));
  } catch {
    return [];
  }
}

export function setPendingDocumentCreation(scope: string | null, requestId: string, pending: boolean) {
  if (!scope || !requestIdPattern.test(requestId)) return;
  try {
    if (pending) sessionStorage.setItem(scope + requestId, '1');
    else sessionStorage.removeItem(scope + requestId);
  } catch {
    // The open editor can still retry with its original identifier.
  }
}
