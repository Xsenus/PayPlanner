// @vitest-environment node

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { runTaskUploadRoute, taskUploadNetworkDiagnostics } from './task-upload-route-lifecycle.mjs';

test('returns the real route result', async () => {
  assert.equal(await runTaskUploadRoute(async () => 503, () => false, () => assert.fail()), 503);
});

test('a disposed context during the scenario remains a primary failure', async () => {
  const primary = new Error('route.fetch: Request context disposed.');
  await assert.rejects(runTaskUploadRoute(async () => { throw primary; }, () => false, () => assert.fail()),
    error => error === primary);
});

test('a failed backend assertion is not suppressed while closing', async () => {
  const primary = new assert.AssertionError({ actual: 500, expected: 503 });
  await assert.rejects(runTaskUploadRoute(async () => { throw primary; }, () => true, () => assert.fail()),
    error => error === primary);
});

test('only the exact route disposal is recorded during close', async () => {
  let recorded = 0;
  await runTaskUploadRoute(async () => { throw new Error('route.fetch: Request context disposed.\nCall log: owned request'); },
    () => true, () => { recorded++; });
  assert.equal(recorded, 1);
});

test('unrelated errors mentioning disposal are not suppressed', async () => {
  const primary = new Error('Unexpected reply: route.fetch: Request context disposed.');
  await assert.rejects(runTaskUploadRoute(async () => { throw primary; }, () => true, () => assert.fail()),
    error => error === primary);
});

test('a pending route observes the actual start of close', async () => {
  let closing = false;
  let fail;
  let recorded = 0;
  const pending = runTaskUploadRoute(() => new Promise((_, reject) => { fail = reject; }),
    () => closing, () => { recorded++; });
  closing = true;
  fail(new Error('route.fetch: Request context disposed.'));
  await pending;
  assert.equal(recorded, 1);
});

test('login failures keep the request start phase and never include URLs or arbitrary error text', () => {
  const api = new URL('http://127.0.0.1:4321/');
  const network = taskUploadNetworkDiagnostics(api);
  const login = network.started(new URL('/api/auth/login?token=private', api), 'POST', 42);
  network.authenticated();
  network.failed(login, 'net::ERR_NO_BUFFER_SPACE');
  network.failed(login, 'net::ERR_PRIVATE_DATA');
  assert.deepEqual(network.failures, [
    { phase: 'before-auth', method: 'POST', category: 'login', code: 'net::ERR_NO_BUFFER_SPACE' },
    { phase: 'before-auth', method: 'POST', category: 'login', code: 'unknown' },
  ]);
});

test('only the owned loopback login and current task upload endpoints produce bounded failure records', () => {
  const api = new URL('http://127.0.0.1:4321/');
  const network = taskUploadNetworkDiagnostics(api);
  network.authenticated();
  const fail = (path, method) => network.failed(network.started(new URL(path, api), method, 42), 'net::ERR_CONNECTION_RESET');
  fail('http://127.0.0.1:8765/api/auth/login', 'POST');
  fail('https://example.invalid/api/tasks/42/files', 'POST');
  fail('/api/tasks/41/files', 'POST');
  fail('/api/tasks/42/files', 'GET');
  fail('/api/tasks/42/files/uploads', 'POST');
  fail('/api/auth/login', 'GET');
  fail('/api/tasks/42/files/extra', 'POST');
  const foreign = new URL('http://example.invalid/api/auth/login');
  assert.equal(taskUploadNetworkDiagnostics(foreign).started(foreign, 'POST', 42), undefined);
  assert.deepEqual(network.failures, []);
  fail('/api/tasks/42/files', 'POST');
  fail('/api/tasks/42/files/uploads?key=private', 'GET');
  assert.deepEqual(network.failures, [
    { phase: 'after-auth', method: 'POST', category: 'upload', code: 'net::ERR_CONNECTION_RESET' },
    { phase: 'after-auth', method: 'GET', category: 'upload-status', code: 'net::ERR_CONNECTION_RESET' },
  ]);
  for (let i = 0; i < 19; i++) fail('/api/tasks/42/files', 'POST');
  assert.equal(network.failures.length, 20);
  assert.equal(network.failures[0].category, 'upload-status');
});
