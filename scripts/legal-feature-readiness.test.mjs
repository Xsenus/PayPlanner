// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const output = mkdtempSync(join(tmpdir(), 'pp-legal-readiness-'));
afterAll(() => rmSync(output, { recursive: true, force: true }));
const production = 'https://api.elitpravo.com/api';
const disabled = {
  externalCourtSync: false, externalCalendarSync: false, courtEvents: false,
  documentTemplateLibrary: false, externalWorkOrderApproval: false, clientPortal: false,
  offlineCalendarReadOnly: false,
};
const approved = { ...disabled, externalCourtSync: true };

// Run the same public CLI as CI, with a process-local fake transport and no network.
const cli = `
  const fixture = JSON.parse(process.env.TEST_FEATURE_RESPONSE);
  globalThis.fetch = async (url, options) => {
    if (url !== fixture.api + '/features' || options.redirect !== 'error'
      || !options.signal || options.headers.Authorization) throw new Error('Unexpected transport');
    if (fixture.offline) throw new Error('Unavailable');
    const response = new Response(fixture.invalidJson ? '{' : JSON.stringify({ legal: fixture.legal }), {
      status: fixture.status ?? 200, headers: { 'content-type': fixture.type ?? 'application/json; charset=utf-8' },
    });
    Object.defineProperty(response, 'url', { value: fixture.url ?? url });
    return response;
  };
  await import('./scripts/run-legal-readiness-report.mjs');
`;
function run({ api = production, legal = approved, ...fixture } = {}) {
  const result = spawnSync(process.execPath, [
    '--input-type=module', '-e', cli, 'readiness',
    '--public-only', '--skip-e2e', '--skip-load', '--fail-on-enabled-legal-flags',
    '--warn-on-feature-flags-summary-failure', '--api-url=' + api, '--output-dir=' + output,
  ], {
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      TEST_FEATURE_RESPONSE: JSON.stringify({ api, legal, ...fixture }),
    },
    encoding: 'utf8', timeout: 10000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe('');
  return result;
}

describe('legal feature release approval', () => {
  it('allows only the reviewed court flag on the production API and records it', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Approved for the PayPlanner production API: externalCourtSync');
  });
  it('still allows the disabled defaults on an isolated instance', () => {
    expect(run({ api: 'http://127.0.0.1:5080/api', legal: disabled }).status).toBe(0);
  });
  it.each(['http://api.elitpravo.com/api', 'https://api.elitpravo.com.invalid/api',
    'https://api.elitpravo.com:444/api', 'https://api.elitpravo.com/preview/api', 'http://127.0.0.1:5080/api'])(
    'does not transfer approval to %s', api => {
      const result = run({ api });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('require explicit release approval: externalCourtSync');
    });
  it.each(Object.keys(disabled).filter(key => key !== 'externalCourtSync'))(
    'blocks the additional flag %s', flag => {
      const result = run({ legal: { ...approved, [flag]: true } });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('require explicit release approval: ' + flag);
    });
  it.each([
    ['missing flag', { legal: { ...approved, clientPortal: undefined } }],
    ['absent legal object', { legal: null }], ['empty object', { legal: {} }], ['array', { legal: [] }],
    ['string', { legal: { ...approved, externalCourtSync: 'true' } }],
    ['unknown flag', { legal: { ...approved, anotherFlag: false } }],
    ['renamed flag', { legal: { ...approved, courtEvents: undefined, other: false } }],
    ['unexpected host', { url: 'https://example.invalid/api/features' }],
    ['redirect', { status: 302 }], ['HTTP failure', { status: 503 }],
    ['malformed JSON', { invalidJson: true }], ['unexpected content type', { type: 'text/html' }],
    ['offline', { offline: true }],
  ])('blocks %s even with the advisory switch', (_, fixture) => {
    const result = run(fixture);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Blocking: featureFlags summary failed');
  });
});
