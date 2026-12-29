// @vitest-environment node

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import integrationConfig, { isolatedComponents } from '../vitest.integration.config';
import { discoverIntegrationTests, integrationScheduling, selectIntegrationTests } from './run-integration-tests.mjs';

const runner = resolve('scripts/run-integration-tests.mjs');
const roots: string[] = [];
const catalog = ['src/nested/alpha.integration.test.ts', 'vite.runtime.integration.test.ts'];

function fixture(exitCode = 0) {
  const root = mkdtempSync(join(tmpdir(), 'pp-integration-runner-'));
  roots.push(root);
  for (const file of [...catalog, 'src/ordinary.test.ts', 'other/ignored.integration.test.ts']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  const child = join(root, 'node_modules/vitest/vitest.mjs');
  mkdirSync(dirname(child), { recursive: true });
  writeFileSync(child, `import { writeFileSync } from 'node:fs';
writeFileSync('invocation.json', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.exitCode = ${exitCode};
`);
  return root;
}

function run(root: string, args: string[] = []) {
  return spawnSync(process.execPath, [runner, ...args], {
    cwd: root, encoding: 'utf8', shell: false,
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('integration runner', () => {
  it('keeps one UI file and the root test in a single serial invocation', () => {
    const root = fixture();
    expect(run(root).status).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'invocation.json'), 'utf8'))).toEqual({
      args: ['run', ...catalog, '--maxWorkers=1'], cwd: root,
    });
  });

  it('uses the bounded config only for multiple UI files with enough available resources', () => {
    const selected = selectIntegrationTests([], [...catalog, 'src/beta.integration.test.ts']);
    const gib = 1024 ** 3;
    expect(integrationScheduling(selected, 4, 6 * gib)).toEqual(['--config', 'vitest.integration.config.ts']);
    expect(integrationScheduling(selected, 3, 8 * gib)).toEqual(['--maxWorkers=1']);
    expect(integrationScheduling(selected, 8, 6 * gib - 1)).toEqual(['--maxWorkers=1']);
    expect(integrationScheduling({ ...selected, serial: true }, 8, 16 * gib)).toEqual(['--maxWorkers=1']);
    expect(integrationScheduling({ ...selected, files: catalog }, 8, 16 * gib)).toEqual(['--maxWorkers=1']);
  });

  it('accepts serial diagnostics without changing the catalog or leaking custom flags to Vitest', () => {
    const root = fixture();
    writeFileSync(join(root, 'src/beta.integration.test.ts'), '');
    expect(run(root, ['--serial', '--reporter=dot']).status).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'invocation.json'), 'utf8')).args).toEqual([
      'run', 'src/beta.integration.test.ts', ...catalog, '--maxWorkers=1', '--reporter=dot',
    ]);
    expect(run(root, ['--serial', '--serial']).status).not.toBe(0);
  });

  it('keeps isolated components and exclusive Vite suites in different ordered groups', () => {
    expect(integrationConfig.test?.projects).toMatchObject([
      { extends: true, test: { name: 'components', isolate: true, maxWorkers: 2, sequence: { groupOrder: 1 } } },
      { extends: true, test: { name: 'serial', isolate: true, maxWorkers: 1, sequence: { groupOrder: 2 } } },
    ]);
    expect(new Set(isolatedComponents).size).toBe(isolatedComponents.length);
    for (const file of isolatedComponents) expect(file).toMatch(/^src\/components\/[\w/]+\.integration\.test\.tsx$/);
  });

  it('collects every integration file in exactly one real Vitest project without running the suites', () => {
    const files = discoverIntegrationTests(process.cwd());
    const result = spawnSync(process.execPath, [
      resolve('node_modules/vitest/vitest.mjs'), 'list', '--filesOnly', '--json', '--config', 'vitest.integration.config.ts',
    ], { encoding: 'utf8', shell: false });
    expect(result.status, result.stderr).toBe(0);
    const rows: { file: string; projectName: string }[] = JSON.parse(result.stdout);
    expect(rows.map(row => relative(process.cwd(), row.file).split(sep).join('/')).sort()).toEqual(files);
    expect(rows.filter(row => row.projectName === 'components')
      .map(row => relative(process.cwd(), row.file).split(sep).join('/')).sort()).toEqual([...isolatedComponents].sort());
    for (const file of isolatedComponents) expect(files).toContain(file);
  });

  it('keeps every current integration file in default discovery', () => {
    expect(discoverIntegrationTests(process.cwd())).toEqual([
      'src/components/Accounts/Accounts.integration.test.tsx',
      'src/components/Accounts/InstallmentPlanner.integration.test.tsx',
      'src/components/Accounts/InvoiceModal.integration.test.tsx',
      'src/components/Accounts/InvoicePaymentReturn.integration.test.tsx',
      'src/components/Accounts/InvoiceServiceReview.integration.test.tsx',
      'src/components/Accounts/PaymentContractReview.integration.test.tsx',
      'src/components/Acts/ActModal.integration.test.tsx',
      'src/components/Calendar/Calendar.integration.test.tsx',
      'src/components/Calendar/PaymentModal.integration.test.tsx',
      'src/components/Cases/CaseFinanceControls.integration.test.tsx',
      'src/components/Cases/CasePostalJournal.integration.test.tsx',
      'src/components/Clients/ClientAddressEntriesForm.integration.test.tsx',
      'src/components/Clients/ClientDetail.integration.test.tsx',
      'src/components/Clients/ClientPassportEntriesForm.integration.test.tsx',
      'src/components/Contracts/ContractDetailPage.integration.test.tsx',
      'src/components/Contracts/ContractModal.integration.test.tsx',
      'src/components/LegalEntities/LegalEntityModal.integration.test.tsx',
      'src/components/Money/MoneyOperations.integration.test.tsx',
      'src/components/Payments/Payments.integration.test.tsx',
      'src/components/Tasks/useTaskBulkBilling.integration.test.tsx',
      'vite.restored-browser.integration.test.ts',
      'vite.restored-runtime.integration.test.ts',
    ]);
  });

  it('forwards only selected files and supported reporter arguments to the real child boundary', () => {
    const root = fixture();
    expect(run(root, [catalog[1], '--reporter', 'verbose', '--reporter=json']).status).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'invocation.json'), 'utf8')).args).toEqual([
      'run', catalog[1], '--maxWorkers=1', '--reporter=verbose', '--reporter=json',
    ]);
  });

  it('normalizes relative Windows paths and deduplicates explicit selections', () => {
    expect(selectIntegrationTests(['./vite.runtime.integration.test.ts', 'src\\nested\\alpha.integration.test.ts', catalog[1]], catalog)).toEqual({
      files: catalog, options: [], serial: false,
    });
  });

  it.each(['missing.integration.test.ts', 'src/ordinary.test.ts', 'src/nested', '*.integration.test.ts', '', '../src/nested/alpha.integration.test.ts'])('rejects invalid selection %j before starting Vitest', (selector) => {
    const root = fixture();
    const result = run(root, [selector]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unknown integration file');
    expect(() => readFileSync(join(root, 'invocation.json'))).toThrow();
  });

  it.each(['--passWithNoTests', '--exclude=src/**', '--coverage=false', '--maxWorkers=8', '--config=other.ts', '--serial=false', '--testNamePattern=missing', '-t', '--watch'])('rejects unsupported option %s before starting Vitest', (option) => {
    const root = fixture();
    expect(run(root, [catalog[0], option]).status).toBe(1);
    expect(() => readFileSync(join(root, 'invocation.json'))).toThrow();
  });

  it.each([['--reporter'], ['--reporter=unknown'], ['--reporter', '--passWithNoTests']])('rejects invalid reporter %j', (...args) => {
    expect(() => selectIntegrationTests(args, catalog)).toThrow('supported --reporter');
  });

  it('fails closed on substring collisions rather than silently including another integration file', () => {
    const files = ['src/a.integration.test.ts', 'src/a.integration.test.tsx'];
    expect(() => selectIntegrationTests([files[0]], files)).toThrow('Ambiguous Vitest file filter');
    expect(selectIntegrationTests(files, files).files).toEqual(files);
  });

  it('shows help without requiring a catalog or starting Vitest', () => {
    const root = fixture();
    rmSync(join(root, 'src'), { recursive: true });
    const result = run(root, ['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('exact repository-relative paths');
    expect(() => readFileSync(join(root, 'invocation.json'))).toThrow();
  });

  it('rejects an empty catalog', () => {
    expect(() => selectIntegrationTests([], [])).toThrow('No integration tests found');
  });

  it('preserves a failed Vitest exit code', () => {
    expect(run(fixture(7)).status).toBe(7);
  });

  it('fails when the child cannot load instead of reporting a successful run', () => {
    const root = fixture();
    rmSync(join(root, 'node_modules/vitest/vitest.mjs'));
    expect(run(root).status).not.toBe(0);
  });
});
