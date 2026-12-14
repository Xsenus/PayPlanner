import { apiService } from '../../services/api';
import type { SecurityMe } from '../../types/securityCenter';

const ACTIVITY_INTERVAL = 30_000;
const SECURITY_SYNC_KEY = 'pp.security-recheck.v1';
const SETTINGS_CHANGED = 'payplanner:security-settings-changed';

export type SessionLockReason = 'expired' | 'hours' | 'pin' | 'unavailable' | 'replaced';
export interface SessionRules {
  userId: number;
  sessionId: string;
  deadline: number | null;
  hoursEnd: number | null;
  pinDeadline: number | null;
  pinEnabled: boolean;
}

export function sessionDenied(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'status' in error
    && (error.status === 401 || error.status === 403 || error.status === 404);
}

// The contract is UTC. DateTime from an existing database can arrive without the Z suffix.
function parseUtc(value: string): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)) return NaN;
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? value : value + 'Z');
}

export function readSessionRules(data: SecurityMe, userId: number, sessionId?: string): SessionRules | null {
  if (data?.userId !== userId || typeof data.currentSessionId !== 'string' || !data.currentSessionId.trim()
    || (sessionId && data.currentSessionId !== sessionId)
    || !Number.isInteger(data.idleMinutes) || data.idleMinutes < 0 || typeof data.dailyReauth !== 'boolean') return null;
  // The API omits properties with null values when a rule has no deadline.
  const deadline = data.lockedAt == null ? null : parseUtc(data.lockedAt);
  const hoursEnd = data.hoursEndAt == null ? null : parseUtc(data.hoursEndAt);
  const pinDeadline = data.pinUntil == null ? null : parseUtc(data.pinUntil);
  if ((deadline === null ? data.dailyReauth || data.idleMinutes > 0 : !Number.isFinite(deadline))
    || (hoursEnd === null ? data.restrictHours : !Number.isFinite(hoursEnd)))
    return null;
  const pinEnabled = data.pinEnabled === true && data.idleMinutes > 0 && (!data.dailyReauth || pinDeadline !== null);
  return { userId, sessionId: data.currentSessionId, deadline, hoursEnd, pinDeadline, pinEnabled };
}

export function dueLock(rules: SessionRules): SessionLockReason | null {
  const now = Date.now();
  if (rules.hoursEnd !== null && rules.hoursEnd <= now) return 'hours';
  if (rules.deadline === null || rules.deadline > now) return null;
  return rules.pinEnabled && (rules.pinDeadline === null || now < rules.pinDeadline) ? 'pin' : 'expired';
}

/** One monitor per confirmed login. A read can observe revocation but must never prolong the session. */
export function watchSession(
  rules: SessionRules,
  current: () => boolean,
  lock: (reason: SessionLockReason, policy: SessionRules) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: number | undefined;
  let policy = rules;
  let lastActivity = -Infinity;
  let activityPending = false;
  let reading = false;
  let revision = 0;

  function stop() {
    controller.abort();
    window.clearTimeout(timer);
    window.clearInterval(poll);
  }

  function finish(reason: SessionLockReason) {
    stop();
    lock(reason, policy);
  }

  function active() {
    if (signal.aborted || !current()) return false;
    const reason = dueLock(policy);
    if (reason) {
      finish(reason);
      return false;
    }
    return true;
  }

  function arm() {
    window.clearTimeout(timer);
    const deadline = Math.min(policy.deadline ?? Infinity, policy.hoursEnd ?? Infinity);
    if (active() && Number.isFinite(deadline)) {
      timer = window.setTimeout(arm, Math.min(2_147_483_647, deadline - Date.now()));
    }
  }

  function informOtherTabs() {
    // A signal only. No credential, user data or locally asserted deadline crosses tabs.
    try { localStorage.setItem(SECURITY_SYNC_KEY, String(Date.now())); } catch { /* Reads still run on focus. */ }
  }

  async function check(kind: 'read' | 'activity' | 'settings') {
    if (!active() || (kind === 'read' && reading)) return;
    const activity = kind === 'activity';
    if (activity) activityPending = true;
    else reading = true;
    const request = ++revision;
    try {
      const data = activity ? await apiService.securityCenter.activity(signal) : await apiService.securityCenter.me(signal);
      if (!active()) return;
      if (activity) informOtherTabs();
      if (request !== revision) return;
      const updated = readSessionRules(data, rules.userId, rules.sessionId);
      if (!updated) return finish('expired');
      policy = updated;
      arm();
    } catch (error) {
      if (signal.aborted || !current()) return;
      if (sessionDenied(error)) finish('expired');
      else if (active() && kind === 'settings') finish('unavailable');
      // On a connection failure the last confirmed deadline remains in force.
    } finally {
      if (activity) activityPending = false;
      else reading = false;
    }
  }

  function interact(event: Event) {
    if (!event.isTrusted || document.hidden || activityPending) return;
    if (event instanceof KeyboardEvent && event.repeat) return;
    const now = Date.now();
    const urgent = policy.deadline !== null && policy.deadline - now <= 10_000;
    if (now - lastActivity < (urgent ? 5_000 : ACTIVITY_INTERVAL)) return;
    lastActivity = now;
    void check('activity');
  }

  function resume() {
    if (!document.hidden) void check('read');
  }

  const poll = window.setInterval(resume, 60_000);
  for (const event of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart']) {
    window.addEventListener(event, interact, { signal, capture: true, passive: true });
  }
  for (const event of ['focus', 'pageshow', 'online']) window.addEventListener(event, resume, { signal });
  document.addEventListener('visibilitychange', resume, { signal });
  window.addEventListener(SETTINGS_CHANGED, () => {
    if (!active()) return;
    informOtherTabs();
    void check('settings');
  }, { signal });
  window.addEventListener('storage', event => {
    if (event.key === SECURITY_SYNC_KEY) void check('read');
  }, { signal });
  arm();
  return stop;
}
