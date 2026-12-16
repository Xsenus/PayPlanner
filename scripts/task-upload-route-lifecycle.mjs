// Closing an owned browser disposes still-pending route.fetch calls. Preserve
// the scenario's primary failure instead of replacing it with that close error.
export async function runTaskUploadRoute(action, isClosing, recordDisposal) {
  try {
    return await action();
  } catch (error) {
    if (!isClosing() || !(error instanceof Error)
      || !error.message.startsWith('route.fetch: Request context disposed.')) throw error;
    recordDisposal();
  }
}

// Store only safe fields at request start. Authentication or the current task
// may have changed by the time Playwright emits requestfailed.
const knownNetworkErrors = new Set([
  'net::ERR_NO_BUFFER_SPACE', 'net::ERR_INSUFFICIENT_RESOURCES', 'net::ERR_ABORTED',
  'net::ERR_CONNECTION_CLOSED', 'net::ERR_CONNECTION_REFUSED', 'net::ERR_CONNECTION_RESET',
  'net::ERR_CONNECTION_TIMED_OUT', 'net::ERR_FAILED', 'net::ERR_EMPTY_RESPONSE', 'net::ERR_TIMED_OUT',
]);

export function taskUploadNetworkDiagnostics(api) {
  const failures = [];
  let phase = 'before-auth';
  return {
    failures,
    authenticated() { phase = 'after-auth'; },
    started(url, method, taskId) {
      if (api.protocol !== 'http:' || api.hostname !== '127.0.0.1' || url.origin !== api.origin) return;
      if (method === 'POST' && url.pathname === '/api/auth/login') return { phase, method, category: 'login' };
      if (method === 'POST' && url.pathname === `/api/tasks/${taskId}/files`) return { phase, method, category: 'upload' };
      if (method === 'GET' && url.pathname === `/api/tasks/${taskId}/files/uploads`) return { phase, method, category: 'upload-status' };
    },
    failed(start, errorText) {
      if (!start) return;
      failures.push({ ...start, code: knownNetworkErrors.has(errorText) ? errorText : 'unknown' });
      if (failures.length > 20) failures.shift();
    },
  };
}
