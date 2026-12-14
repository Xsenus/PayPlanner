import { createClientRequestId } from './clientRequestId';
import type { User } from '../services/authService';
import type { InvoiceEditorDraftState } from './invoiceEditorBridge';

export type PinInvoiceMode = 'memory' | 'discard';

export const pinInvoiceKey = (userId: number) => `pp.invoice-pin-mode.v1.${userId}`;

function readChoice(userId: number): { mode: PinInvoiceMode; version: string } | null {
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  try {
    const value = window.localStorage.getItem(pinInvoiceKey(userId));
    if (value === null || value === 'memory') return { mode: 'memory', version: 'memory' };
    if (/^memory:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) return { mode: 'memory', version: value };
    return { mode: 'discard', version: 'discard' };
  } catch { return null; }
}

export function readPinInvoiceMode(userId: number): PinInvoiceMode | null {
  return readChoice(userId)?.mode ?? null;
}

export function savePinInvoiceMode(userId: number, value: PinInvoiceMode): boolean {
  if (!Number.isSafeInteger(userId) || userId <= 0 || (value !== 'memory' && value !== 'discard')) return false;
  try {
    // A tab can miss a discard followed immediately by re-enabling recovery.
    // Rotate the preference version in the same write. It contains no draft or session data.
    const stored = value === 'memory' ? `memory:${createClientRequestId()}` : value;
    window.localStorage.setItem(pinInvoiceKey(userId), stored);
    return window.localStorage.getItem(pinInvoiceKey(userId)) === stored;
  } catch { return false; }
}

interface Session { userId: number; sessionId: string }
interface InvoiceSnapshot {
  draft: InvoiceEditorDraftState;
  source: string;
  plan: string;
  planTouched: boolean;
}

export interface SuspendedInvoice extends Session {
  version: string;
  access: string;
  snapshot: InvoiceSnapshot;
}

export function isCurrentPinInvoice(saved: SuspendedInvoice) {
  const choice = readChoice(saved.userId);
  return choice?.mode === 'memory' && choice.version === saved.version;
}

function access(user: User) {
  return JSON.stringify([user.id, user.role, user.companyIds, user.companies, user.departmentId, user.isEmployee]);
}

// One AuthProvider, one tab. A suspended form never enters browser storage,
// the cross-page draft bridge, the network or the DOM of the lock screen.
export function createPinInvoice() {
  let editor: { id: number; read: () => InvoiceSnapshot | null } | null = null;
  let available: SuspendedInvoice | null = null;
  const baseline = new WeakMap<InvoiceEditorDraftState, Omit<InvoiceSnapshot, 'draft'>>();

  return {
    register(id: number, read: () => InvoiceSnapshot | null) {
      const entry = { id, read };
      editor = entry;
      return () => { if (editor === entry) editor = null; };
    },
    clear() {
      available = null;
      editor = null;
    },
    capture(user: User | null, rules: Session): SuspendedInvoice | undefined {
      if (!user || user.id !== rules.userId || !rules.sessionId || !user.isActive || !user.isApproved) return;
      const choice = readChoice(user.id);
      if (choice?.mode !== 'memory' || (editor && editor.id !== user.id)) return;
      const scope = access(user);
      if (!editor && available?.sessionId === rules.sessionId && available.access === scope && available.version === choice.version) return available;
      const snapshot = editor?.read();
      if (snapshot) return { userId: user.id, sessionId: rules.sessionId, version: choice.version, access: scope, snapshot };
    },
    confirm(saved: SuspendedInvoice | undefined, user: User, rules: Session) {
      available = saved && user.id === rules.userId && saved.userId === user.id && saved.sessionId === rules.sessionId
        && user.isActive && user.isApproved && isCurrentPinInvoice(saved)
        && saved.access === access(user) ? saved : null;
    },
    take(user: User | null) {
      const saved = available;
      available = null;
      if (!user || !saved || saved.userId !== user.id || saved.access !== access(user)
        || !user.isActive || !user.isApproved || !isCurrentPinInvoice(saved)) return null;
      const { draft, ...origin } = saved.snapshot;
      baseline.set(draft, origin);
      return draft;
    },
    baseline(draft: InvoiceEditorDraftState | null | undefined) {
      return draft ? baseline.get(draft) : undefined;
    },
  };
}

export type PinInvoice = ReturnType<typeof createPinInvoice>;
