import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { installTaskNotificationRefreshObserver } from './task-notification-refresh-observer.mjs';

const apiOrigin = 'http://127.0.0.1:5080';
const summaryUrl = `${apiOrigin}/api/notifications/inbox/unread-summary`;
const summaryBody = JSON.stringify({ notifications: 7, newTasks: 2, unreadMessages: 3, newInvoices: 1 });
function browser(fetchImpl = async () => new Response(summaryBody)) {
  const listeners = new Map();
  const calls = [];
  const window = {
    location: { href: 'http://127.0.0.1:5173/' },
    addEventListener: (name, listener) => listeners.set(name, listener),
    fetch(...args) {
      assert.equal(this, window);
      calls.push(args);
      return fetchImpl(...args);
    },
  };
  vm.runInNewContext(`(${installTaskNotificationRefreshObserver.toString()})(apiOrigin)`, {
    window, apiOrigin, URL,
    Date: { now() { throw new Error('Clock comparisons must not decide request completion.'); } },
  });
  return {
    window, calls,
    notify: detail => listeners.get('payplanner:user-notifications-changed')({ detail }),
    journalChanged: () => listeners.get('payplanner:task-journal-realtime-changed')(),
    refreshStarted: () => window.__taskUploadUnreadSummaryStartedRevision >= window.__taskUploadNotificationRevision,
    refreshed: () => window.__taskUploadUnreadSummaryRefreshRevision >= window.__taskUploadNotificationRevision,
  };
}

test('only the selected publication and a subsequent summary qualify before reload', async () => {
  const b = browser();
  b.notify({ notificationId: 66 });
  b.notify({ notificationId: '70' });
  b.notify({ notificationId: 0 });
  await b.window.fetch(summaryUrl);
  assert.deepEqual([...b.window.__taskUploadNotificationIds], [66]);
  b.notify({ notificationId: 70 });
  assert.equal(b.window.__taskUploadNotificationIds.has(70), true);
  assert.equal(b.refreshed(), false);
  await b.window.fetch(summaryUrl);
  assert.equal(b.refreshed(), true);
});

test('a journal change during the notification read still needs a subsequent completed summary', async () => {
  const b = browser();
  b.notify();
  const earlier = b.window.fetch(summaryUrl);
  b.journalChanged();
  await earlier;
  assert.equal(b.refreshStarted(), false);
  assert.equal(b.refreshed(), false);
  await b.window.fetch(summaryUrl);
  assert.equal(b.refreshStarted(), true);
  assert.equal(b.refreshed(), true);
  assert.equal(b.calls.length, 2);
});

test('observes a real successful read after the event and preserves fetch arguments and response', async () => {
  const response = new Response(summaryBody);
  const b = browser(async () => response);
  b.notify();
  assert.equal(b.refreshStarted(), false);
  assert.equal(b.refreshed(), false);
  const options = { headers: { Authorization: 'synthetic' }, cache: 'no-store' };
  assert.equal(await b.window.fetch(summaryUrl, options), response);
  assert.deepEqual(b.calls, [[summaryUrl, options]]);
  assert.equal(await response.text(), summaryBody);
  assert.equal(b.refreshStarted(), true);
  assert.equal(b.refreshed(), true);
  b.notify();
  assert.equal(b.refreshStarted(), false);
  assert.equal(b.refreshed(), false);
});

test('a response to a request started before the event cannot satisfy the latest refresh', async () => {
  let complete;
  const b = browser(() => new Promise(resolve => { complete = resolve; }));
  const pending = b.window.fetch(summaryUrl);
  b.notify();
  complete(new Response(summaryBody));
  await pending;
  assert.equal(b.refreshStarted(), false);
  assert.equal(b.refreshed(), false);
});

test('does not mark a pending or failed body as successfully refreshed', async () => {
  let completeBody;
  let bodyStarted;
  const started = new Promise(resolve => { bodyStarted = resolve; });
  const response = {
    status: 200,
    clone: () => ({ arrayBuffer: () => new Promise((resolve, reject) => {
      completeBody = { resolve, reject };
      bodyStarted();
    }) }),
  };
  const b = browser(async () => response);
  b.notify();
  const pending = b.window.fetch(summaryUrl);
  await started;
  assert.equal(b.refreshStarted(), true);
  assert.equal(b.refreshed(), false);
  completeBody.reject(new Error('synthetic connection interrupted'));
  assert.equal(await pending, response);
  assert.equal(b.refreshed(), false);
});

test('ignores non-success, other endpoints, foreign origins and non-GET requests', async () => {
  const b = browser(async () => new Response(summaryBody));
  b.notify();
  for (const [url, options] of [
    [`${apiOrigin}/api/notifications/inbox`, undefined],
    ['http://127.0.0.1:5081/api/notifications/inbox/unread-summary', undefined],
    [`${apiOrigin}/api/notifications/inbox/unread-count`, undefined],
    [summaryUrl, { method: 'POST' }],
  ]) await b.window.fetch(url, options);
  assert.equal(b.refreshStarted(), false);
  assert.equal(b.refreshed(), false);
  const denied = browser(async () => new Response('denied', { status: 403 }));
  denied.notify();
  await denied.window.fetch(summaryUrl);
  assert.equal(denied.refreshed(), false);
});

test('preserves network rejection and handles Request objects without sending another request', async () => {
  const failure = new Error('synthetic network failure');
  const failed = browser(async () => { throw failure; });
  failed.notify();
  await assert.rejects(failed.window.fetch(summaryUrl), error => error === failure);
  assert.equal(failed.refreshed(), false);
  const b = browser();
  b.notify();
  await b.window.fetch(new Request(summaryUrl));
  assert.equal(b.refreshed(), true);
  assert.equal(b.calls.length, 1);
});
