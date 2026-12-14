import { API_BASE_URL } from './apiBaseUrl';
import { createRestoredRuntimeFetch, type RestoredRuntimeFetch } from './restoredRuntimeFetch';
import { parseRestoredRuntimeMode, requireRestoredInstanceId } from '../utils/restoredRuntimeSafety';

let restoredFetch: RestoredRuntimeFetch | undefined;

function getRestoredFetch(): RestoredRuntimeFetch {
  return restoredFetch ??= createRestoredRuntimeFetch(
    API_BASE_URL,
    requireRestoredInstanceId(import.meta.env.VITE_RESTORED_RUNTIME_INSTANCE_ID),
    (request, options) => globalThis.fetch(request, options),
  );
}

export function ensureRestoredApiIdentity(): Promise<void> {
  return parseRestoredRuntimeMode(import.meta.env.VITE_RESTORED_RUNTIME_ISOLATION)
    ? getRestoredFetch().verify() : Promise.resolve();
}

/** Shared by authentication, business APIs and attachment/export downloads. */
export const apiFetch: typeof fetch = (input, init) => {
  // The API owns the HttpOnly device cookie. Never opt third-party requests into credentials.
  if (init?.credentials === undefined && !(input instanceof Request)) {
    const base = new URL(API_BASE_URL, globalThis.location?.href);
    const target = new URL(String(input), globalThis.location?.href);
    const prefix = base.pathname.replace(/\/$/, '');
    if (base.origin === target.origin && (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))) {
      init = { ...init, credentials: 'include' };
    }
  }
  if (!parseRestoredRuntimeMode(import.meta.env.VITE_RESTORED_RUNTIME_ISOLATION)) {
    return globalThis.fetch(input, init);
  }
  return getRestoredFetch()(input, init);
};
