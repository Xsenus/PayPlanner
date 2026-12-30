import { setTimeout as delay } from 'node:timers/promises';

// Serialized into the CLI fixture. Only a successful security check on this API
// can identify the session whose empty activity POST is unrelated to the case.
export function createSessionActivityCheck(page, api) {
  let authorization;
  page.on('response', response => {
    if (response.url() !== api + '/api/security/me') return;
    const request = response.request();
    if (request.method() !== 'GET') return;
    const bearer = request.headers().authorization;
    if (response.status() === 200 && /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(bearer)) authorization = bearer;
    else authorization = undefined;
  });
  return request => !!authorization && request.method() === 'POST'
    && request.url() === api + '/api/security/activity'
    && request.headers().authorization === authorization
    && !request.postDataBuffer()?.length;
}

// Serialized into the browser fixture. A read-only invoice visit can initialize
// missing table preferences once. It must never replace an existing record.
export function createInvoiceTableInitializationCheck(page, api) {
  const url = api + '/api/user-settings/accounts_table_settings';
  let missing = false;
  let consumed = false;
  page.on('response', response => {
    if (response.url() !== url || response.request().method() !== 'GET') return;
    missing = response.status() === 204 && response.request().frame() === page.mainFrame();
  });
  return request => {
    if (consumed || !missing || request.method() !== 'PUT' || request.url() !== url + '/initialize'
      || request.frame() !== page.mainFrame()) return false;
    try {
      const payload = request.postDataJSON();
      if (Object.keys(payload).join() !== 'value' || typeof payload.value !== 'string') return false;
      const record = JSON.parse(payload.value);
      if (Object.keys(record).sort().join() !== 'columnOrder,columnWidths,pageSize,visibleColumns'
        || !Array.isArray(record.columnOrder) || !record.columnOrder.every(key => typeof key === 'string')
        || !Array.isArray(record.visibleColumns) || !record.visibleColumns.every(key => record.columnOrder.includes(key))
        || !record.columnWidths || typeof record.columnWidths !== 'object' || Array.isArray(record.columnWidths)
        || !Object.entries(record.columnWidths).every(([key, width]) => record.columnOrder.includes(key) && Number.isFinite(width))
        || !Number.isInteger(record.pageSize) || record.pageSize < 1) return false;
    } catch { return false; }
    consumed = true;
    return true;
  };
}

// Chromium can hand a fetch directly to blob() and leave DevTools with an
// empty POST body. Tee just this response before the app reads it. Cancel only
// the unused branch, without waiting for the app to finish the original one.
export function observeInvoicePrintPdf(printUrl) {
  const fetch = window.fetch.bind(window);
  window.fetch = (...args) => {
    const pending = fetch(...args);
    if ((args[1]?.method ?? args[0]?.method) !== 'POST') return pending;
    const url = args[0]?.url ?? String(args[0]);
    if (!url.startsWith(printUrl + '?') || new URL(url).searchParams.get('format') !== 'pdf') return pending;
    return pending.then(response => {
      if (response.status === 200 && response.url === url && response.body) {
        void response.clone().body.cancel();
      }
      return response;
    });
  };
}

// Serialized into the isolated CLI session. Chrome exposes its built-in PDF
// viewer to context-wide routing. These packaged files have no network origin.
export function isNativePdfViewerAsset(request, printing) {
  if (!printing || request.method() !== 'GET') return false;
  const url = new URL(request.url());
  if (url.port || url.username || url.password) return false;
  const builtin = url.protocol === 'chrome:' && url.hostname === 'resources';
  const viewer = url.protocol === 'chrome-extension:' && url.hostname === 'mhjfbmdgcfjbbpaeojofohoefgiehjai';
  return (builtin || viewer) && ['stylesheet', 'script', 'image', 'font'].includes(request.resourceType());
}

function processExists(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

// The CLI may report that a session is closed before its detached daemon exits.
// Verify the PID reported by open and retry only the same named session.
export async function closeCaseBrowserSession(pid, close, { exists = processExists, wait = delay } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Expected the owned browser daemon PID.');
  for (let attempt = 0; attempt < 2; attempt++) {
    await close();
    for (const interval of [0, 100, 250, 500, 1000, 1500]) {
      if (interval) await wait(interval);
      if (!exists(pid)) return;
    }
  }
  throw new Error('The owned browser daemon did not exit after closing its session.');
}

// Serialized into Playwright CLI's minimal VM. Keep all state and dependencies
// inside the function; this observes actual requests without replacing them.
export async function waitForCaseRestartResolution(unresolved, succeeded, waitAtPhase, retired, operation) {
  if (operation !== undefined) {
    if (operation?.attempt !== 1 || !['fulfilled', 'rejected'].includes(operation.phase)
      || (operation.phase === 'fulfilled' && (operation.ownedTerminal !== true
        || !['retired', 'uploaded'].includes(operation.receiptStatus))))
      throw new Error('The real owned retirement operation has no settled terminal result.');
    // Reconnection can replace a notice after the real API promise has already
    // acknowledged the receipt. A durable row alone cannot choose this branch.
    const accepted = operation.phase === 'fulfilled';
    const result = accepted ? (retired && operation.receiptStatus === 'retired' ? succeeded.or(retired).first() : succeeded)
      : retired ? unresolved.or(retired).first() : unresolved;
    await waitAtPhase(result, 'restart-resolution');
    return !accepted;
  }
  // The restart acknowledgement precedes the browser's fallback proof read.
  // Decide only after the UI has actually resolved that read, under its existing deadline.
  // A reconnect refresh can replace a transient notice with the durable retired
  // receipt. It still requires explicit confirmation; it is not an acknowledged release.
  const retained = retired ? unresolved.or(retired) : unresolved;
  const outcome = retired ? retained.or(succeeded).first() : retained.or(succeeded);
  await waitAtPhase(outcome, 'restart-resolution');
  // A successful notice takes precedence over the durable row that may remain.
  return retired ? !await succeeded.isVisible() && (await unresolved.isVisible() || await retired.isVisible()) : unresolved.isVisible();
}

// Observe the real API promise without changing its receiver, arguments, identity,
// result or rejection. No request, token, error text or receipt payload is stored.
export function observeCaseRetirementOperation(service, caseId, uploadKey) {
  const descriptor = Object.getOwnPropertyDescriptor(service, 'retireCaseDocumentUpload');
  const original = service.retireCaseDocumentUpload;
  let current = { attempt: 0, phase: 'idle', ownedTerminal: false, receiptStatus: 'unknown' };
  const wrapped = function (...args) {
    const matching = args[0] === caseId && typeof args[1] === 'string' && args[1].toLowerCase() === uploadKey.toLowerCase();
    const observation = matching ? { attempt: Math.min(current.attempt + 1, 65), phase: 'pending', ownedTerminal: false, receiptStatus: 'unknown' } : null;
    if (observation) current = observation;
    let result;
    try { result = original.apply(this, args); }
    catch (error) { if (observation) observation.phase = 'rejected'; throw error; }
    if (observation) void Promise.resolve(result).then(receipt => {
      observation.phase = 'fulfilled';
      try {
        const own = typeof receipt?.uploadKey === 'string' && receipt.uploadKey.toLowerCase() === uploadKey.toLowerCase();
        observation.receiptStatus = ['retired', 'uploaded'].includes(receipt?.status) ? receipt.status : 'unknown';
        observation.ownedTerminal = own && (receipt.status === 'retired' || receipt.status === 'uploaded'
          && Number.isSafeInteger(receipt.documentId) && receipt.documentId > 0
          && Number.isSafeInteger(receipt.version) && receipt.version > 0
          && typeof receipt.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(receipt.sha256)
          && typeof receipt.documentKey === 'string' && receipt.documentKey.length > 0);
      } catch { observation.ownedTerminal = false; observation.receiptStatus = 'unknown'; }
    }, () => { observation.phase = 'rejected'; });
    return result;
  };
  Object.defineProperty(service, 'retireCaseDocumentUpload', descriptor
    ? { ...descriptor, value: wrapped } : { configurable: true, writable: true, enumerable: false, value: wrapped });
  return { snapshot: () => ({ ...current }), restore: () => {
    if (service.retireCaseDocumentUpload !== wrapped) return;
    if (descriptor) Object.defineProperty(service, 'retireCaseDocumentUpload', descriptor);
    else delete service.retireCaseDocumentUpload;
  } };
}

// Observe the real response without replacing transport or retaining its payload.
// Only bounded metadata for this exact owned key may enter failure diagnostics.
export function createCaseRetirementProofTrace(page, apiOrigin, caseId, uploadKey) {
  const records = [];
  const started = Date.now();
  const elapsed = () => Math.max(0, Math.min(3_600_000, Date.now() - started));
  const observe = response => {
    const request = response.request();
    const url = new URL(request.url());
    const keys = url.searchParams.getAll('uploadKeys');
    if (records.length >= 64 || request.method() !== 'GET' || url.origin !== apiOrigin
      || url.pathname !== '/api/v2/cases/' + caseId + '/documents/uploads'
      || keys.length !== 1 || keys[0].toLowerCase() !== uploadKey.toLowerCase()) return;
    const status = response.status();
    const record = { status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0,
      responseAtMs: elapsed(), bodyAtMs: null, body: 'pending', count: null, exactRetired: false };
    records.push(record);
    void Promise.resolve().then(() => response.json()).then(payload => {
      record.bodyAtMs = elapsed();
      record.body = Array.isArray(payload) ? 'array' : 'other';
      record.count = Array.isArray(payload) ? Math.min(payload.length, 65) : null;
      record.exactRetired = status === 200 && Array.isArray(payload) && payload.length === 1
        && typeof payload[0]?.uploadKey === 'string' && payload[0].uploadKey.toLowerCase() === uploadKey.toLowerCase()
        && payload[0].status === 'retired';
    }).catch(() => { record.bodyAtMs = elapsed(); record.body = 'unreadable'; });
  };
  page.on('response', observe);
  return { snapshot: () => records.map(record => ({ ...record })), dispose: () => page.off('response', observe) };
}

// Fetch the real upload once, then finish earlier reads before publishing its
// response to React. Upload start and completion both change the panel revision.
export async function completeCaseUploadResponse(route, caseReads) {
  const response = await route.fetch();
  await caseReads.drain('document-upload');
  return route.fulfill({ response });
}

export function createCaseStartupReadTrace(page, apiOrigin, caseId) {
  const records = [];
  const requests = new WeakMap();
  const observe = request => {
    const url = new URL(request.url());
    if (url.origin !== apiOrigin || records.length >= 64) return;
    const kind = request.method() === 'POST' && url.pathname === '/api/auth/login' ? 'login'
      : request.method() !== 'GET' ? null
        : url.pathname === '/api/v2/cases/' + caseId ? 'case-details'
          : url.pathname === '/api/notifications/inbox' ? 'inbox'
            : url.pathname === '/api/v2/cases/appeal-deadlines/expiring' ? 'appeal-deadlines'
              : url.pathname.startsWith('/api/') ? 'other-read' : null;
    if (!kind) return;
    const record = { kind, started: Date.now(), finished: null, status: null, outcome: 'pending' };
    requests.set(request, record);
    records.push(record);
  };
  const response = value => {
    const record = requests.get(value.request());
    const status = value.status();
    if (record && Number.isInteger(status) && status >= 100 && status <= 599) record.status = status;
  };
  const finish = outcome => request => {
    const record = requests.get(request);
    if (record) { record.finished = Date.now(); record.outcome = outcome; }
  };
  const finished = finish('finished');
  const failed = finish('failed');
  page.on('request', observe);
  page.on('response', response);
  page.on('requestfinished', finished);
  page.on('requestfailed', failed);
  return {
    snapshot: () => records.map(record => ({ kind: record.kind, status: record.status, outcome: record.outcome,
      elapsedMs: Math.min(3_600_000, Math.max(0, (record.finished ?? Date.now()) - record.started)) })),
    dispose() {
      page.off('request', observe); page.off('response', response);
      page.off('requestfinished', finished); page.off('requestfailed', failed);
    },
  };
}

export function isCaseBoundaryRead(request, apiOrigin, caseId) {
  const url = new URL(request.url());
  return url.origin === apiOrigin && ((request.method() === 'GET' && url.pathname.startsWith('/api/'))
    || (request.method() === 'POST' && url.pathname === '/api/v2/cases/' + caseId + '/activity'));
}

export function createCaseReadLifecycle(page, isOwnedRead, timeoutMs, describeRead) {
  const pending = new Map();
  let draining = false;
  let failuresDuringDrain = 0;
  let disposed = false;
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const begin = request => {
    if (isOwnedRead(request)) pending.set(request, { stage: 'awaiting-response', status: null, started: Date.now() });
  };
  const finish = request => pending.delete(request);
  const fail = request => { if (pending.delete(request) && draining) failuresDuringDrain++; };
  page.on('request', begin);
  page.on('requestfinished', finish);
  page.on('requestfailed', fail);
  return {
    snapshot: () => ({ pending: pending.size, failuresDuringDrain }),
    drain: async (phase, beforeReadDrain) => {
      check(!disposed && !draining, 'Case reads cannot start an overlapping or closed drain');
      check(['client-navigation', 'server-restart', 'editor-open', 'retirement-confirmation', 'document-tab', 'document-upload', 'court-source-check', 'browser-close'].includes(phase), 'Unknown case read boundary');
      draining = true;
      let active = true;
      let waitingAt = 'prerequisite';
      let timer;
      try {
        await Promise.race([
          (async () => {
            // Any initial readiness prerequisite shares this same deadline.
            if (beforeReadDrain) await beforeReadDrain();
            if (!active) return;
            do {
              waitingAt = 'reads';
              await Promise.all([...pending].map(async ([request, observation]) => {
                const response = await request.response();
                check(response !== null, 'An existing case read failed before ' + phase);
                observation.stage = 'awaiting-body';
                observation.status = response.status();
                if (request.method() === 'POST')
                  check(observation.status === 200, 'The owned case activity write must succeed before ' + phase);
                check(await response.finished() === null, 'An existing case response body failed before ' + phase);
                observation.stage = 'awaiting-terminal-event';
              }));
              if (!active) return;
              waitingAt = 'bring-to-front';
              await page.bringToFront();
              if (!active) return;
              waitingAt = 'awaiting-frame';
              await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => resolveFrame())));
              if (!active) return;
              check(failuresDuringDrain === 0, 'An existing case read was interrupted before ' + phase);
            } while (pending.size);
          })(),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const stage = waitingAt === 'reads'
                ? ([...pending.values()].find(read => read.stage !== 'awaiting-terminal-event')?.stage ?? 'awaiting-terminal-event')
                : waitingAt;
              const diagnostic = describeRead ? ' CASE_READ_TIMEOUT ' + JSON.stringify({
                stage,
                pending: [...pending].slice(0, 8).map(([request, read]) => ({
                  kind: describeRead(request), stage: read.stage, status: read.status, ageMs: Date.now() - read.started,
                })),
              }) : '';
              reject(new Error('Existing case reads did not complete before ' + phase + ' within ' + timeoutMs
                + 'ms (pending=' + pending.size + ', frame=' + (waitingAt === 'awaiting-frame') + ')' + diagnostic));
            }, timeoutMs);
          }),
        ]);
        check(pending.size === 0, 'Owned boundary must not abort existing case reads');
      } finally {
        active = false;
        clearTimeout(timer);
        draining = false;
      }
    },
    dispose: () => {
      disposed = true;
      page.off('request', begin);
      page.off('requestfinished', finish);
      page.off('requestfailed', fail);
    },
  };
}

// Serialized into Playwright CLI. Keep all dependencies and state inside this
// function. This observes sockets without changing reconnect policy or timing.
export function createCaseRestartObserver(apiOrigin, onProof) {
  const expectedOrigin = new URL(apiOrigin).origin;
  const sockets = new Map();
  let begun = false;
  let acknowledged = false;
  let previous = [];
  const live = record => !record.closed && record.socket.isClosed() === false;
  const previousClosed = () => previous.length > 0 && previous.every(record => record.closed);
  const hasProof = () => acknowledged && previousClosed()
    && [...sockets.values()].some(record => record.afterPreviousClose && record.handshake && live(record));
  const notify = () => { if (hasProof()) onProof?.(); };
  return {
    observeSocket(socket) {
      if (typeof socket?.url !== 'function' || typeof socket?.isClosed !== 'function') return false;
      let address;
      try { address = new URL(socket.url()); } catch { return false; }
      if (!['ws:', 'wss:'].includes(address.protocol)
        || address.origin.replace(/^ws/, 'http') !== expectedOrigin
        || address.pathname !== '/hubs/notifications') return false;
      if (sockets.has(socket)) return true;
      sockets.set(socket, {
        socket,
        closed: socket.isClosed() === true,
        handshake: false,
        afterPreviousClose: begun && previousClosed(),
      });
      return true;
    },
    onHandshake(socket, payload) {
      const record = sockets.get(socket);
      if (!record || !live(record) || typeof payload !== 'string' || !payload.startsWith('{}\u001e')) return;
      record.handshake = true;
      notify();
    },
    onClose(socket) {
      const record = sockets.get(socket);
      if (record) record.closed = true;
    },
    beginRestart() {
      if (begun) throw new Error('The owned restart can begin only once');
      if (![...sockets.values()].some(record => record.handshake && live(record)))
        throw new Error('An established notifications connection is required before the owned restart');
      previous = [...sockets.values()].filter(live);
      begun = true;
    },
    acknowledgeRestart() {
      if (!begun || acknowledged) throw new Error('The owned restart acknowledgement is out of order');
      acknowledged = true;
      notify();
    },
    hasProof,
    snapshot() {
      const records = [...sockets.values()];
      return {
        initialReady: !begun && records.some(record => record.handshake && live(record)),
        begun,
        acknowledged,
        previousSockets: previous.length,
        previousClosed: previous.filter(record => record.closed).length,
        newCandidates: records.filter(record => record.afterPreviousClose).length,
        liveHandshakes: records.filter(record => record.afterPreviousClose && record.handshake && live(record)).length,
        proved: hasProof(),
      };
    },
  };
}

// The court panel starts reads in effects. An empty pending set before those effects
// begin is not evidence that the current editor or overview has finished loading.
export function waitForCourtPanelReads(completeRead, casePath, phase) {
  const status = casePath + '/court-sync/status';
  const tasks = casePath + '/hearing-tasks';
  const logs = casePath + '/court-sync/logs';
  const paths = {
    editor: [status, tasks],
    overview: [status],
    firstSync: [status, tasks, logs, casePath, casePath + '/court-instances'],
    secondSync: [status, tasks, logs],
  }[phase];
  if (!Array.isArray(paths)) throw new Error('Unknown court read boundary');
  return Promise.all(paths.map(path => completeRead(path)));
}
