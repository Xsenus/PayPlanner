import type { Tab } from './types/tabs';

// Object IDs and form values stay out of history.state. Restore them only from a
// recognized route for the signed-in employee, after checking current access.
export type AppHistoryEntry = { ppOwnerId: number; ppStep: number };

export function appHistoryEntry(): AppHistoryEntry | null {
  if (typeof window === 'undefined') return null;
  const state = window.history.state;
  if (!Number.isSafeInteger(state?.ppOwnerId) || state.ppOwnerId <= 0
    || !Number.isSafeInteger(state.ppStep) || state.ppStep < 0) return null;
  return { ppOwnerId: state.ppOwnerId, ppStep: state.ppStep };
}

export function pushAppRoute(href: string, ownerId?: number) {
  const previous = appHistoryEntry();
  const ppOwnerId = ownerId ?? previous?.ppOwnerId;
  const entry = ppOwnerId ? { ppOwnerId, ppStep: (previous?.ppStep ?? 0) + 1 } : null;
  window.history.pushState(entry, '', href);
}

export const NESTED_ROUTE_CHANGED = 'pp:nested-route-changed';

export function writeSettingsRoute(href: string, replace = false) {
  if (href === window.location.pathname + window.location.search + window.location.hash) return;
  if (replace) window.history.replaceState(appHistoryEntry(), '', href);
  else pushAppRoute(href);
  window.dispatchEvent(new Event(NESTED_ROUTE_CHANGED));
}

export function initialRequestId() {
  if (typeof window === 'undefined') return null;
  const query = new URLSearchParams(window.location.search);
  const raw = query.get('requestId');
  if (query.get('ppTab') !== 'requests' || !raw || !/^[1-9]\d*$/.test(raw)) return null;
  return Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

export function hasOpenRouteEditor(tab: Tab) {
  if (tab === 'actCreate' || tab === 'contractCreate') return true;
  const editors = '[role="dialog"], [aria-modal="true"], dialog[open], .fixed.inset-0 form, '
    + '#invoice-edit-form, #act-edit-form, form[id^="payment-form-"]';
  const selectors = editors + ', [data-dirty="true"], [data-unsaved="true"], [data-task-editor="true"]';
  return Array.from(document.querySelectorAll(selectors)).some(element => {
    if (element.closest('[hidden], [aria-hidden="true"], .hidden, .pointer-events-none')) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (element.matches('[data-unsaved="true"], [data-dirty="true"]')) return true;
    const fields = element.matches('[data-task-editor="true"]') ? [element] : Array.from(element.querySelectorAll(
      'textarea, select, input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="search"])',
    ));
    return fields.some(field => !field.matches(':disabled, [readonly], [aria-readonly="true"]')
      && !field.closest('[hidden], [aria-hidden="true"], .hidden'));
  });
}
