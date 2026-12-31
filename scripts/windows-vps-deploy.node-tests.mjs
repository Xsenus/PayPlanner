import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { andreyInstalledRevision } from './prepare-deployment-plan.mjs';
import { archiveReference, configuration, connectionArguments, createPrivateDirectory, deploy, haltCommand, haltDeployment, linuxFiles, nativeRun, nativeStream, redact, shellQuote, trustedHostLine, validatePrivateRecovery } from './windows-vps-deploy.mjs';

const sha = 'a'.repeat(40);
const hostBlob = Buffer.from('synthetic host key for orchestration tests');
const fingerprint = 'SHA256:' + createHash('sha256').update(hostBlob).digest('base64').replace(/=+$/, '');
const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic-private-material-only\n-----END OPENSSH PRIVATE KEY-----\n';
const scan = `185.46.10.202 ssh-ed25519 ${hostBlob.toString('base64')}\n`;

function fixture(t) {
  const root = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'payplanner-bridge-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  for (const name of [...linuxFiles, 'deploy-vps.sh', 'windows-vps-deploy.mjs', 'prepare-deployment-plan.mjs', 'prepare-deployment-package.mjs']) writeFileSync(join(root, 'scripts', name), readFileSync(resolve('scripts', name)));
  mkdirSync(join(root, 'out'));
  mkdirSync(join(root, 'recovery'));
  const systemRoot = join(root, 'windows');
  mkdirSync(join(systemRoot, 'System32/OpenSSH'), { recursive: true });
  for (const name of ['ssh', 'scp']) writeFileSync(join(systemRoot, 'System32/OpenSSH', name + '.exe'), 'synthetic');
  const keyscanExecutable = join(root, 'git/usr/bin/ssh-keyscan.exe');
  mkdirSync(dirname(keyscanExecutable), { recursive: true });
  writeFileSync(keyscanExecutable, 'synthetic compatible scanner');
  writeFileSync(join(root, `payplanner_${sha}.tar.gz`), 'qualified archive placeholder');
  const env = { VPS_HOST: '185.46.10.202', VPS_USER: 'root', VPS_PORT: '22', DEPLOY_SHA: sha,
    DEPLOY_ARCHIVE_NAME: `payplanner_${sha}.tar.gz`, VPS_SSH_HOST_FINGERPRINT: fingerprint, VPS_SSH_KEY: key,
    PUBLIC_API_HEALTH_URL: 'https://api.elitpravo.com/api/health', PUBLIC_FRONTEND_URL: 'https://crm.elitpravo.com/',
    PAYPLANNER_WEBPUSH_PRIVATE_KEY: 'synthetic-vapid-private-value', PAYPLANNER_WEBPUSH_SUBJECT: "mailto:quote'example@example.invalid",
    RUNNER_TEMP: root, SystemRoot: systemRoot };
  const config = configuration(env, root);
  config.keyscanExecutable = keyscanExecutable;
  return { root, env, config };
}

function harness(config, fail) {
  const calls = [];
  const logs = [];
  let directory;
  return { calls, logs, directory: () => directory,
    options: { platform: 'win32', log: value => logs.push(value),
      prepare: () => ({ plan: { releaseSha: sha, previousRevision: 'b'.repeat(40), expectedApiSha256: 'c'.repeat(64),
        expectedPreviousApiSha256: 'd'.repeat(64), backupUtc: '20261026T120000Z', historyManifest: { sha256: 'e'.repeat(64) },
        offsiteHistoryReceipt: { sha256: 'f'.repeat(64) } },
        qualificationRaw: Buffer.from('{"runId":"123","runAttempt":"1"}'), historyRaw: Buffer.from('{}'), historyManifestRaw: Buffer.from('{}'),
        offsiteRoot: join(config.root, 'recovery') }),
      recoveryWorkspace: recovery => mkdtempSync(join(recovery.temporaryRoot, 'payplanner-deploy-')),
      stream: async (executable, args, destination, options) => {
        const call = { tool: 'stream', args, options }; calls.push(call);
        if (fail?.(call)) throw Object.assign(new Error('synthetic stream failure'), { status: 24 });
        writeFileSync(destination, gzipSync('synthetic stopped backup'));
      },
      workspace: () => { directory = mkdtempSync(join(config.temporaryRoot, 'payplanner-deploy-')); return directory; },
      run: (executable, args, options) => {
        const call = { executable, tool: basename(executable), args, options }; calls.push(call);
        if (fail?.(call)) throw Object.assign(new Error('synthetic failure'), { status: 23, stderr: config.remoteEnv.PAYPLANNER_WEBPUSH_PRIVATE_KEY });
        if (call.tool === 'ssh-keyscan.exe') return scan;
        if (call.tool === 'python') {
          const list = Buffer.from('synthetic native listing');
          writeFileSync(join(dirname(args.at(-1)), 'database.list'), list);
          writeFileSync(args.at(-1), JSON.stringify({ schemaVersion: 1, rootAccepted: false, verifiedOutsideVps: false,
            backupServerPath: `/opt/payplanner/deploy-backups/manual-${sha}-20261026T120000Z`, backupManifestSha256: '1'.repeat(64),
            allListedFilesCopied: true, allCopiedHashesMatched: true, allEntryMetadataMatched: true, sourceBeforeAfterExact: true,
            offsitePgRestoreListExitCode: 0, offsitePgRestoreListSha256: createHash('sha256').update(list).digest('hex'),
            archive: { bytes: Buffer.byteLength('synthetic stopped backup'),
              sha256: createHash('sha256').update('synthetic stopped backup').digest('hex') } })); return '';
        }
        if (args.at(-1).startsWith('umask 077;')) return `/tmp/payplanner-${args.at(-1).includes('control-') ? 'control' : 'preflight'}-${sha}-A1b2C3d4\n`;
        if (args.at(-1).startsWith('python3 -B')) return JSON.stringify({ entries: [{ path: 'BACKUP-SHA256SUMS', sha256: '1'.repeat(64) }] }) + '\n';
        return '';
      },
    } };
}

test('requires the exact target, full revision, matching archive, host pin and structured configuration', t => {
  const { env, root } = fixture(t);
  for (const [name, value] of [['VPS_HOST', 'other.invalid'], ['VPS_USER', 'guest'], ['VPS_PORT', '2222'], ['DEPLOY_SHA', 'main'],
    ['DEPLOY_ARCHIVE_NAME', 'old.tar.gz'], ['VPS_SSH_HOST_FINGERPRINT', ''], ['VPS_SSH_KEY', ''], ['PAYPLANNER_WEBPUSH_SUBJECT', 'x\nInjected=1']]) {
    assert.throws(() => configuration({ ...env, [name]: value }, root));
  }
});

test('matches the actual host key fingerprint and refuses changed keys', t => {
  const { config } = fixture(t);
  assert.equal(trustedHostLine(scan, config), `payplanner-vps ssh-ed25519 ${hostBlob.toString('base64')}\n`);
  assert.throws(() => trustedHostLine(scan.replace(hostBlob.toString('base64'), Buffer.from('wrong host').toString('base64')), config), /fingerprint mismatch/);
});

test('a host-key mismatch creates no credential directory and never authenticates', async t => {
  const { config } = fixture(t);
  config.fingerprint = 'SHA256:' + 'B'.repeat(43);
  const state = harness(config);
  await assert.rejects(deploy(config, state.options), /fingerprint mismatch/);
  assert.equal(state.directory(), undefined);
  assert.deepEqual(state.calls.map(call => call.tool), ['ssh-keyscan.exe']);
  assert.equal(state.calls[0].executable, config.keyscanExecutable);
});

test('missing compatible scanner fails before materialising a credential without an unpinned fallback', async t => {
  const { config } = fixture(t);
  rmSync(config.keyscanExecutable);
  const state = harness(config);
  await assert.rejects(deploy(config, state.options), /OpenSSH client is required/);
  assert.equal(state.calls.length, 0);
  assert.equal(state.directory(), undefined);
});

test('schedules both Linux scripts and exact transferred-byte checks before package upload', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  await deploy(config, state.options);
  const preflight = state.calls.findIndex(call => call.options.input?.includes('test "$(uname -s)" = Linux'));
  const upload = state.calls.findIndex(call => call.tool === 'scp.exe' && call.args.includes(config.archive));
  const installation = state.calls.findIndex(call => call.args.at(-1).includes('--execute install '));
  for (const name of ['deploy-roadmap-candidate-review.json', 'deploy-roadmap-candidate-delta.json',
    'deploy-act-annual-review.json', 'deploy-act-annual-delta.json', 'deploy-unified-review.json', 'deploy-unified-delta.json']) {
    assert.ok(linuxFiles.includes(name), 'Reviewed candidate data must reach Linux preflight');
    const transfer = state.calls.find(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-') && call.args.some(arg => basename(arg) === name));
    assert.ok(transfer, 'Reviewed candidate data must also reach the installer control directory');
    const path = transfer.args.find(arg => basename(arg) === name);
    assert.ok(path.startsWith(state.directory()), 'Installer data must come from the immutable invocation snapshot');
  }
  assert.ok(preflight > 0 && upload > preflight && installation > upload);
  const script = state.calls[preflight].options.input;
  const preflightTransfer = state.calls.find(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-preflight-'));
  assert.ok(preflightTransfer, 'Linux checks must receive their files before they run');
  for (const name of ['deployment-baseline.json', 'deployment-baseline-current.json', 'deployment-baseline-act-annual.json',
    'deployment-baseline-unified.json', 'deployment-baseline-andrey-installed.json', 'deployment-baseline-crm-follow-up.json',
    'deployment-baseline-1.14.967-installed.json', 'deployment-baseline-1.14.968-installed.json',
    'deployment-baseline-1.14.969-installed.json', 'deployment-baseline-1.14.970-installed.json',
    'deployment-baseline-1.14.971-installed.json', 'deployment-baseline-1.14.972-installed.json',
    'deployment-baseline-1.14.976-installed.json', 'deployment-baseline-1.14.976-2546aa67f-installed.json', 'deployment-baseline-1.14.977-installed.json',
    'deployment-baseline-case-workflow.json', 'deploy-case-workflow-review.json', 'deploy-case-workflow-delta.json',
    'deployment-baseline-1.14.978-installed.json', 'deployment-baseline-security-center.json', 'deployment-baseline-1.14.979-installed.json',
    'deployment-baseline-1.14.980-installed.json', 'deployment-baseline-1.14.981-installed.json', 'deployment-baseline-1.14.982-installed.json',
    'deployment-baseline-1.14.982-881005871-installed.json',
    'deployment-baseline-1.14.983-installed.json',
    'deployment-baseline-1.14.983-fe10d3ced-installed.json',
    'deployment-baseline-1.14.983-046ee33af-installed.json',
    'deployment-baseline-1.14.983-9b91fa9ee-installed.json',
    'deployment-baseline-1.14.984-installed.json',
    'deployment-baseline-1.14.985-installed.json',
    'deployment-baseline-1.14.986-installed.json',
    'deployment-baseline-1.14.987-installed.json',
    'deployment-baseline-1.14.988-installed.json',
    'deployment-baseline-1.14.989-installed.json',
    'deployment-baseline-1.14.990-installed.json',
    'deployment-baseline-1.14.991-installed.json',
    'deployment-baseline-1.14.992-installed.json',
    'deployment-baseline-1.14.993-installed.json',
    'deployment-baseline-1.14.994-installed.json',
    'deployment-baseline-1.14.995-installed.json',
    'deployment-baseline-1.14.996-installed.json',
    'deployment-baseline-1.14.1000-installed.json',
    'deployment-baseline-1.14.1001-installed.json',
    'deployment-baseline-1.14.1002-installed.json',
    'deployment-baseline-1.14.1007-installed.json',
    'deployment-baseline-1.14.1008-installed.json',
    'deployment-baseline-1.14.1009-installed.json',
    'deployment-baseline-1.14.1010-installed.json',
    'deployment-baseline-1.14.1011-installed.json',
    'deployment-baseline-1.14.1012-installed.json',
    'deployment-baseline-1.14.1013-installed.json',
    'deployment-baseline-invoice-receipts.json', 'deploy-invoice-receipts-review.json', 'deploy-invoice-receipts-delta.json',
    'deployment-baseline-corrections.json', 'deploy-corrections-review.json', 'deploy-corrections-delta.json',
    'deploy-security-center-review.json', 'deploy-security-center-delta.json']) {
    assert.ok(preflightTransfer.args.some(arg => basename(arg) === name), name + ' is required by the Linux database proof tests');
    const digest = createHash('sha256').update(readFileSync(join(config.root, 'scripts', name))).digest('hex');
    assert.ok(script.includes(digest + '  ' + name + '\n'), name + ' must be verified after transfer');
  }
  assert.match(script, /bash prune-deploy-backups\.test\.sh\nbash preserve-data-protection-keys\.test\.sh/);
  assert.match(script, /python3 -B deploy-history-archive\.test\.py\n/);
  assert.match(script, /export TMPDIR="\$PWD\/fixtures"/);
  assert.match(script, /sha256sum -c -/);
  const backup = state.calls.findIndex(call => call.args.at(-1).includes('--execute backup '));
  const copy = state.calls.findIndex(call => call.tool === 'stream');
  const verified = state.calls.findIndex(call => call.tool === 'python');
  assert.ok(upload < backup && backup < copy && copy < verified && verified < installation);
  assert.match(script, /command -v gzip/);
  assert.match(state.calls[copy].args.at(-1), /set -o pipefail/);
  assert.match(state.calls[copy].args.at(-1), /gzip -1/);
  assert.equal(state.calls[copy].options.timeout, 1_200_000);
  assert.match(state.calls[verified].args.join(' '), /pg_restore\.exe/);
  const evidence = state.logs.find(line => line.startsWith('Private recovery evidence: ')).slice('Private recovery evidence: '.length);
  assert.equal(readFileSync(join(evidence, 'stopped.tar'), 'utf8'), 'synthetic stopped backup');
  assert.ok(!existsSync(join(evidence, 'stopped.tar.gz')));
  assert.ok(existsSync(join(evidence, 'offsite-verified.json')));
  assert.ok(state.calls.some(call => call.args.at(-1).startsWith('rm -rf -- ') && state.calls.indexOf(call) < upload));
  assert.ok(!existsSync(state.directory()));
});

const securityBaselines = ['security-center', '1.14.979-installed', '1.14.980-installed', '1.14.981-installed', '1.14.982-installed', '1.14.982-881005871-installed', '1.14.983-installed', '1.14.983-fe10d3ced-installed', '1.14.983-046ee33af-installed', '1.14.983-9b91fa9ee-installed', '1.14.984-installed', '1.14.985-installed', '1.14.986-installed', '1.14.987-installed', '1.14.988-installed', '1.14.989-installed', '1.14.990-installed', '1.14.991-installed', '1.14.992-installed', '1.14.993-installed', '1.14.994-installed', '1.14.995-installed', '1.14.996-installed'];
const correctionBaselines = ['corrections', '1.14.1000-installed', '1.14.1001-installed', '1.14.1002-installed', '1.14.1007-installed', '1.14.1008-installed', '1.14.1009-installed', '1.14.1010-installed', '1.14.1011-installed', '1.14.1012-installed', '1.14.1013-installed', 'invoice-receipts'];
for (const baseline of ['case-workflow', '1.14.976-installed', '1.14.976-2546aa67f-installed', '1.14.977-installed', ...securityBaselines, ...correctionBaselines]) {
  test(`includes both installed and new schema evidence for ${baseline}`, async t => {
    const { config } = fixture(t);
    const state = harness(config);
    if (baseline === 'invoice-receipts') {
      const review = JSON.parse(readFileSync(resolve('scripts/deploy-invoice-receipts-review.json')));
      for (const source of Object.keys(review.migrationSourceFiles)) {
        assert.match(source, /^backend\/[A-Za-z0-9_./]+\.cs$/);
        assert.ok(!source.includes('..'));
        mkdirSync(dirname(join(config.root, source)), { recursive: true });
        writeFileSync(join(config.root, source), readFileSync(resolve(source)));
      }
    }
    const prepare = state.options.prepare;
    state.options.prepare = () => {
      const prepared = prepare();
      Object.assign(prepared.plan, JSON.parse(readFileSync(resolve(`scripts/deployment-baseline-${baseline}.json`), 'utf8')));
      return prepared;
    };
    await deploy(config, state.options);
    const controls = state.calls.find(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-'));
    for (const profile of ['andrey', 'case-workflow']) {
      for (const part of ['review', 'delta']) {
        assert.ok(controls.args.includes(join(state.directory(), `deploy-${profile}-${part}.json`)));
      }
    }
    for (const part of ['review', 'delta']) {
      assert.equal(controls.args.includes(join(state.directory(), `deploy-security-center-${part}.json`)),
        securityBaselines.includes(baseline) || correctionBaselines.includes(baseline));
      assert.equal(controls.args.includes(join(state.directory(), `deploy-corrections-${part}.json`)), correctionBaselines.includes(baseline));
      assert.equal(controls.args.includes(join(state.directory(), `deploy-invoice-receipts-${part}.json`)), baseline === 'invoice-receipts');
    }
  });
}

test('rejects a mismatched corrections plan before transferring installer controls or the archive', async t => {
  const baseline = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-corrections.json'), 'utf8'));
  const installed = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1000-installed.json'), 'utf8'));
  const workflows = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1002-installed.json'), 'utf8'));
  const journal = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1007-installed.json'), 'utf8'));
  assert.equal(journal.previousRevision, 'b752d13b82250e4b239ed9b6725599c66b047b45');
  assert.deepEqual(journal.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1008']);
  assert.equal(journal.expectedMigration, null);
  assert.deepEqual(journal.expectedBaselineMigrationRows, workflows.expectedBaselineMigrationRows);
  const contractReview = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1008-installed.json'), 'utf8'));
  assert.equal(contractReview.previousRevision, '37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28');
  assert.deepEqual(contractReview.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1009']);
  assert.equal(contractReview.expectedMigration, null);
  assert.deepEqual(contractReview.expectedBaselineMigrationRows, journal.expectedBaselineMigrationRows);
  const terminationClient = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1009-installed.json'), 'utf8'));
  assert.equal(terminationClient.previousRevision, 'b0a59b1017783ef6d1c476d269104786f44c1afd');
  assert.deepEqual(terminationClient.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1010']);
  assert.equal(terminationClient.expectedMigration, null);
  assert.deepEqual(terminationClient.expectedBaselineMigrationRows, contractReview.expectedBaselineMigrationRows);
  const maxTaskAlerts = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1010-installed.json'), 'utf8'));
  assert.equal(maxTaskAlerts.previousRevision, '434d1b80e5c791fdbf1fd789387ec670185081d6');
  assert.deepEqual(maxTaskAlerts.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1011']);
  assert.equal(maxTaskAlerts.expectedMigration, null);
  assert.deepEqual(maxTaskAlerts.expectedBaselineMigrationRows, terminationClient.expectedBaselineMigrationRows);
  const calendarScope = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1011-installed.json'), 'utf8'));
  assert.equal(calendarScope.previousRevision, '983558e1268d6ef7f2847816ef6f9b9c419f8f7a');
  assert.deepEqual(calendarScope.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1012']);
  assert.equal(calendarScope.expectedMigration, null);
  assert.deepEqual(calendarScope.expectedBaselineMigrationRows, maxTaskAlerts.expectedBaselineMigrationRows);
  const calendarTotals = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1012-installed.json'), 'utf8'));
  assert.equal(calendarTotals.previousRevision, '031ef6ea338655068d6154f867de41a10c3f0025');
  assert.deepEqual(calendarTotals.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1013']);
  assert.equal(calendarTotals.expectedMigration, null);
  assert.deepEqual(calendarTotals.expectedBaselineMigrationRows, calendarScope.expectedBaselineMigrationRows);
  const caseFinance = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1013-installed.json'), 'utf8'));
  assert.equal(caseFinance.previousRevision, '2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282');
  assert.deepEqual(caseFinance.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1014']);
  assert.equal(caseFinance.expectedMigration, null);
  const receipts = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-invoice-receipts.json'), 'utf8'));
  assert.equal(receipts.expectedReleaseSeeds.length, 94);
  assert.deepEqual(receipts.expectedBaselineMigrationRows, caseFinance.expectedBaselineMigrationRows);
  assert.deepEqual(caseFinance.expectedBaselineMigrationRows, calendarTotals.expectedBaselineMigrationRows);
  const migrations = baseline.expectedMigration.split('+');
  for (const [name, patch, reason] of [
    ['wrong revision', { previousRevision: 'b'.repeat(40) }, /Corrections require installed/],
    ['missing migrations', { expectedMigration: null }, /Exact corrections migrations/],
    ['partial migrations', { expectedMigration: migrations.slice(0, -1).join('+') }, /Exact corrections migrations/],
    ['reordered migrations', { expectedMigration: [...migrations].reverse().join('+') }, /Exact corrections migrations/],
    ['different catalog', { expectedReleaseCatalogSha256: 'f'.repeat(64) }, /Corrections catalog differs/],
    ['wrong workflow revision', { ...workflows, previousRevision: baseline.previousRevision }, /1\.14\.1007 requires installed/],
    ['workflow missing journal release', { ...workflows, expectedReleaseSeeds: workflows.expectedReleaseSeeds.slice(1) }, /plan differs: expectedReleaseSeeds/],
    ['workflow missing payment pages', { ...workflows, expectedReleaseSeeds: workflows.expectedReleaseSeeds.slice(0, -1) }, /plan differs: expectedReleaseSeeds/],
    ['1008 catalog on older revision', { ...journal, previousRevision: workflows.previousRevision }, /1\.14\.1008 requires installed 1\.14\.1007/],
    ['1007 with old catalog', { ...journal, expectedReleaseCatalogSha256: workflows.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['1008 missing release', { ...journal, expectedReleaseSeeds: [] }, /plan differs: expectedReleaseSeeds/],
    ['1008 replays old release', { ...journal, expectedReleaseSeeds: [...journal.expectedReleaseSeeds, workflows.expectedReleaseSeeds[0]] }, /plan differs: expectedReleaseSeeds/],
    ['1008 reapplies corrections', { ...journal, expectedMigration: baseline.expectedMigration }, /plan differs: expectedMigration/],
    ['1008 loses migration rows', { ...journal, expectedBaselineMigrationRows: baseline.expectedBaselineMigrationRows }, /plan differs: expectedBaselineMigrationRows/],
    ['1008 loses protected table', { ...journal, expectedProtectedTables: journal.expectedProtectedTables.slice(1) }, /plan differs: expectedProtectedTables/],
    ['1008 stale API', { ...journal, expectedPreviousApiSha256: workflows.expectedPreviousApiSha256 }, /plan differs: expectedPreviousApiSha256/],
    ['1008 stale migrations assembly', { ...journal, expectedPreviousMigrationsSha256: workflows.expectedPreviousMigrationsSha256 }, /plan differs: expectedPreviousMigrationsSha256/],
    ['1009 on an older API', { ...contractReview, previousRevision: journal.previousRevision }, /1\.14\.1009 requires installed 1\.14\.1008/],
    ['1008 stale catalog', { ...contractReview, expectedReleaseCatalogSha256: journal.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['1009 missing seed', { ...contractReview, expectedReleaseSeeds: [] }, /plan differs: expectedReleaseSeeds/],
    ['1009 extra release', { ...contractReview, expectedReleaseSeeds: [...contractReview.expectedReleaseSeeds, journal.expectedReleaseSeeds[0]] }, /plan differs: expectedReleaseSeeds/],
    ['1009 incomplete schema', { ...contractReview, expectedBaselineMigrationRows: contractReview.expectedBaselineMigrationRows.slice(1) }, /plan differs: expectedBaselineMigrationRows/],
    ['1009 changes API hash', { ...contractReview, expectedPreviousApiSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousApiSha256/],
    ['1009 changes migrations hash', { ...contractReview, expectedPreviousMigrationsSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousMigrationsSha256/],
    ['1010 on an older API', { ...terminationClient, previousRevision: contractReview.previousRevision }, /1\.14\.1010 requires installed 1\.14\.1009/],
    ['1009 stale catalog', { ...terminationClient, expectedReleaseCatalogSha256: contractReview.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['1010 missing seed', { ...terminationClient, expectedReleaseSeeds: [] }, /plan differs: expectedReleaseSeeds/],
    ['1010 extra release', { ...terminationClient, expectedReleaseSeeds: [...terminationClient.expectedReleaseSeeds, contractReview.expectedReleaseSeeds[0]] }, /plan differs: expectedReleaseSeeds/],
    ['1010 incomplete schema', { ...terminationClient, expectedBaselineMigrationRows: terminationClient.expectedBaselineMigrationRows.slice(1) }, /plan differs: expectedBaselineMigrationRows/],
    ['1010 changes API hash', { ...terminationClient, expectedPreviousApiSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousApiSha256/],
    ['1010 changes migrations hash', { ...terminationClient, expectedPreviousMigrationsSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousMigrationsSha256/],
    ['1011 on an older API', { ...maxTaskAlerts, previousRevision: terminationClient.previousRevision }, /1\.14\.1011 requires installed 1\.14\.1010/],
    ['1010 stale catalog', { ...maxTaskAlerts, expectedReleaseCatalogSha256: terminationClient.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['1011 missing seed', { ...maxTaskAlerts, expectedReleaseSeeds: [] }, /plan differs: expectedReleaseSeeds/],
    ['1011 extra release', { ...maxTaskAlerts, expectedReleaseSeeds: [...maxTaskAlerts.expectedReleaseSeeds, terminationClient.expectedReleaseSeeds[0]] }, /plan differs: expectedReleaseSeeds/],
    ['1011 incomplete schema', { ...maxTaskAlerts, expectedBaselineMigrationRows: maxTaskAlerts.expectedBaselineMigrationRows.slice(1) }, /plan differs: expectedBaselineMigrationRows/],
    ['1011 changes API hash', { ...maxTaskAlerts, expectedPreviousApiSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousApiSha256/],
    ['1011 changes migrations hash', { ...maxTaskAlerts, expectedPreviousMigrationsSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousMigrationsSha256/],
    ['1012 on an older API', { ...calendarScope, previousRevision: maxTaskAlerts.previousRevision }, /1\.14\.1012 requires installed 1\.14\.1011/],
    ['1011 stale catalog', { ...calendarScope, expectedReleaseCatalogSha256: maxTaskAlerts.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['1012 missing seed', { ...calendarScope, expectedReleaseSeeds: [] }, /plan differs: expectedReleaseSeeds/],
    ['1012 extra release', { ...calendarScope, expectedReleaseSeeds: [...calendarScope.expectedReleaseSeeds, maxTaskAlerts.expectedReleaseSeeds[0]] }, /plan differs: expectedReleaseSeeds/],
    ['1012 incomplete schema', { ...calendarScope, expectedBaselineMigrationRows: calendarScope.expectedBaselineMigrationRows.slice(1) }, /plan differs: expectedBaselineMigrationRows/],
    ['1012 changes API hash', { ...calendarScope, expectedPreviousApiSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousApiSha256/],
    ['1012 changes migrations hash', { ...calendarScope, expectedPreviousMigrationsSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousMigrationsSha256/],
    ['1013 on an older API', { ...calendarTotals, previousRevision: calendarScope.previousRevision }, /1\.14\.1013 requires installed 1\.14\.1012/],
    ['1012 stale catalog', { ...calendarTotals, expectedReleaseCatalogSha256: calendarScope.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['1013 missing seed', { ...calendarTotals, expectedReleaseSeeds: [] }, /plan differs: expectedReleaseSeeds/],
    ['1013 extra release', { ...calendarTotals, expectedReleaseSeeds: [...calendarTotals.expectedReleaseSeeds, calendarScope.expectedReleaseSeeds[0]] }, /plan differs: expectedReleaseSeeds/],
    ['1013 incomplete schema', { ...calendarTotals, expectedBaselineMigrationRows: calendarTotals.expectedBaselineMigrationRows.slice(1) }, /plan differs: expectedBaselineMigrationRows/],
    ['1013 changes API hash', { ...calendarTotals, expectedPreviousApiSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousApiSha256/],
    ['1013 changes migrations hash', { ...calendarTotals, expectedPreviousMigrationsSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousMigrationsSha256/],
    ['1014 on an older API', { ...caseFinance, previousRevision: calendarTotals.previousRevision }, /1\.14\.1014 requires installed 1\.14\.1013/],
    ['1013 stale catalog', { ...caseFinance, expectedReleaseCatalogSha256: calendarTotals.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['receipts wrong source', { ...receipts, previousRevision: caseFinance.previousRevision }, /require installed 1\.14\.1014/],
    ['receipts missing migration', { ...receipts, expectedMigration: null }, /Exact invoice receipt migration required/],
    ['1014 missing seed', { ...caseFinance, expectedReleaseSeeds: [] }, /plan differs: expectedReleaseSeeds/],
    ['1014 extra release', { ...caseFinance, expectedReleaseSeeds: [...caseFinance.expectedReleaseSeeds, calendarTotals.expectedReleaseSeeds[0]] }, /plan differs: expectedReleaseSeeds/],
    ['1014 incomplete schema', { ...caseFinance, expectedBaselineMigrationRows: caseFinance.expectedBaselineMigrationRows.slice(1) }, /plan differs: expectedBaselineMigrationRows/],
    ['1014 changes API hash', { ...caseFinance, expectedPreviousApiSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousApiSha256/],
    ['1014 changes migrations hash', { ...caseFinance, expectedPreviousMigrationsSha256: 'f'.repeat(64) }, /plan differs: expectedPreviousMigrationsSha256/],
    ['wrong installed revision', { ...installed, previousRevision: baseline.previousRevision }, /1\.14\.1001 requires installed/],
    ['replayed migrations', { ...installed, expectedMigration: baseline.expectedMigration }, /plan differs: expectedMigration/],
    ['missing installed rows', { ...installed, expectedBaselineMigrationRows: baseline.expectedBaselineMigrationRows }, /plan differs: expectedBaselineMigrationRows/],
    ['wrong next catalog', { ...installed, expectedReleaseCatalogSha256: baseline.expectedReleaseCatalogSha256 }, /plan differs: expectedReleaseCatalogSha256/],
    ['replayed releases', { ...installed, expectedReleaseSeeds: baseline.expectedReleaseSeeds }, /plan differs: expectedReleaseSeeds/],
  ]) {
    await t.test(name, async child => {
      const { config } = fixture(child);
      const state = harness(config);
      const prepared = state.options.prepare();
      Object.assign(prepared.plan, baseline, patch);
      state.options.prepare = () => prepared;
      await assert.rejects(deploy(config, state.options), reason);
      assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
      assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
      assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
      assert.ok(!existsSync(state.directory()));
    });
  }
});

test('rejects a substituted 1.14.1007 baseline even when the supplied plan matches it', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const path = join(config.root, 'scripts', 'deployment-baseline-1.14.1007-installed.json');
  const journal = JSON.parse(readFileSync(path, 'utf8'));
  journal.expectedReleaseSeeds[0].items[0].text += ' altered';
  writeFileSync(path, JSON.stringify(journal));
  const prepared = state.options.prepare();
  Object.assign(prepared.plan, journal);
  state.options.prepare = () => prepared;
  await assert.rejects(deploy(config, state.options), /Reviewed installed Andrey baseline differs/);
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
  assert.ok(!existsSync(state.directory()));
});

test('rejects a substituted 1.14.1008 baseline even when the supplied plan matches it', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const path = join(config.root, 'scripts', 'deployment-baseline-1.14.1008-installed.json');
  const contractReview = JSON.parse(readFileSync(path, 'utf8'));
  contractReview.expectedReleaseSeeds[0].items[0].text += ' altered';
  writeFileSync(path, JSON.stringify(contractReview));
  const prepared = state.options.prepare();
  Object.assign(prepared.plan, contractReview);
  state.options.prepare = () => prepared;
  await assert.rejects(deploy(config, state.options), /Reviewed installed Andrey baseline differs/);
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
  assert.ok(!existsSync(state.directory()));
});

test('rejects a substituted 1.14.1009 baseline even when the supplied plan matches it', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const path = join(config.root, 'scripts', 'deployment-baseline-1.14.1009-installed.json');
  const terminationClient = JSON.parse(readFileSync(path, 'utf8'));
  terminationClient.expectedReleaseSeeds[0].items[0].text += ' altered';
  writeFileSync(path, JSON.stringify(terminationClient));
  const prepared = state.options.prepare();
  Object.assign(prepared.plan, terminationClient);
  state.options.prepare = () => prepared;
  await assert.rejects(deploy(config, state.options), /Reviewed installed Andrey baseline differs/);
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
  assert.ok(!existsSync(state.directory()));
});

test('rejects a substituted 1.14.1010 baseline even when the supplied plan matches it', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const path = join(config.root, 'scripts', 'deployment-baseline-1.14.1010-installed.json');
  const maxTaskAlerts = JSON.parse(readFileSync(path, 'utf8'));
  maxTaskAlerts.expectedReleaseSeeds[0].items[0].text += ' altered';
  writeFileSync(path, JSON.stringify(maxTaskAlerts));
  const prepared = state.options.prepare();
  Object.assign(prepared.plan, maxTaskAlerts);
  state.options.prepare = () => prepared;
  await assert.rejects(deploy(config, state.options), /Reviewed installed Andrey baseline differs/);
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
  assert.ok(!existsSync(state.directory()));
});

test('rejects a substituted 1.14.1011 baseline even when the supplied plan matches it', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const path = join(config.root, 'scripts', 'deployment-baseline-1.14.1011-installed.json');
  const calendarScope = JSON.parse(readFileSync(path, 'utf8'));
  calendarScope.expectedReleaseSeeds[0].items[0].text += ' altered';
  writeFileSync(path, JSON.stringify(calendarScope));
  const prepared = state.options.prepare();
  Object.assign(prepared.plan, calendarScope);
  state.options.prepare = () => prepared;
  await assert.rejects(deploy(config, state.options), /Reviewed installed Andrey baseline differs/);
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
  assert.ok(!existsSync(state.directory()));
});

test('rejects a substituted 1.14.1012 baseline even when the supplied plan matches it', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const path = join(config.root, 'scripts', 'deployment-baseline-1.14.1012-installed.json');
  const calendarTotals = JSON.parse(readFileSync(path, 'utf8'));
  calendarTotals.expectedReleaseSeeds[0].items[0].text += ' altered';
  writeFileSync(path, JSON.stringify(calendarTotals));
  const prepared = state.options.prepare();
  Object.assign(prepared.plan, calendarTotals);
  state.options.prepare = () => prepared;
  await assert.rejects(deploy(config, state.options), /Reviewed installed Andrey baseline differs/);
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
  assert.ok(!existsSync(state.directory()));
});

test('rejects a substituted 1.14.1013 baseline even when the supplied plan matches it', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const path = join(config.root, 'scripts', 'deployment-baseline-1.14.1013-installed.json');
  const caseFinance = JSON.parse(readFileSync(path, 'utf8'));
  caseFinance.expectedReleaseSeeds[0].items[0].text += ' altered';
  writeFileSync(path, JSON.stringify(caseFinance));
  const prepared = state.options.prepare();
  Object.assign(prepared.plan, caseFinance);
  state.options.prepare = () => prepared;
  await assert.rejects(deploy(config, state.options), /Reviewed installed Andrey baseline differs/);
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-')));
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute ')));
  assert.ok(!existsSync(state.directory()));
});

test('delivers the reviewed Andrey evidence to the Linux installer from the Windows snapshot', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const prepare = state.options.prepare;
  state.options.prepare = () => {
    const prepared = prepare();
    prepared.plan.previousRevision = andreyInstalledRevision;
    prepared.plan.expectedMigration = null;
    return prepared;
  };
  await deploy(config, state.options);
  const controls = state.calls.find(call => call.tool === 'scp.exe' && call.args.at(-1).includes('/tmp/payplanner-control-'));
  for (const name of ['deploy-andrey-review.json', 'deploy-andrey-delta.json']) {
    assert.ok(controls.args.includes(join(state.directory(), name)));
  }
});

test('a failed Linux gate blocks archive transfer and installation, preserves native failure and cleans credentials', async t => {
  const { config } = fixture(t);
  const state = harness(config, call => call.options.input?.includes('test "$(uname -s)" = Linux'));
  await assert.rejects(deploy(config, state.options), /native exit 23/);
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute install ')));
  assert.ok(state.calls.some(call => call.args.at(-1).startsWith('rm -rf -- ')));
  assert.ok(!existsSync(state.directory()));
});

test('changing a local checked script during Linux preflight blocks the release upload', async t => {
  const { config } = fixture(t);
  const state = harness(config, call => {
    if (call.options.input?.includes('test "$(uname -s)" = Linux')) writeFileSync(join(config.root, 'scripts', linuxFiles[0]), 'changed');
    return false;
  });
  await assert.rejects(deploy(config, state.options), /deployment input changed/);
  assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
  assert.ok(!existsSync(state.directory()));
});

test('secrets never enter command arguments, child environment or remote stdin', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  await deploy(config, state.options);
  for (const call of state.calls) {
    const exposed = JSON.stringify({ args: call.args, env: call.options.env });
    for (const secret of config.secrets.filter(Boolean)) assert.ok(!exposed.includes(secret));
    assert.equal(call.options.env.VPS_SSH_KEY, undefined);
    assert.equal(call.options.env.PAYPLANNER_WEBPUSH_PRIVATE_KEY, undefined);
  }
  for (const call of state.calls) {
    for (const secret of config.secrets.filter(Boolean)) assert.ok(!(call.options.input ?? '').includes(secret));
  }
  assert.equal(shellQuote("value'quoted"), "'value'\\''quoted'");
});

function referencedDelivery(config) {
  const state = harness(config);
  const { prepare, run } = state.options;
  const body = Buffer.from('synthetic stopped backup');
  const sha256 = createHash('sha256').update(body).digest('hex');
  const sid = 'S-1-5-21-123-456-789-1001';
  const adapter = { inspect: paths => ({ sid, items: paths.map(path => ({
    path, owner: sid, reparse: false, directory: true, fixed: true, format: 'NTFS', streams: [],
    rules: [{ sid, rights: 2032127, allow: true, inheritOnly: false }]
  })) }) };
  const { offsiteRoot, plan } = prepare();
  const directory = 'payplanner-deploy-X12345';
  const operator = { offsiteRoot, expectedPreviousRevision: plan.previousRevision, stoppedArchive: { directory, sha256 } };
  const reference = join(offsiteRoot, directory, 'stopped.tar');
  mkdirSync(dirname(reference));
  writeFileSync(reference, body);
  writeFileSync(join(dirname(reference), 'offsite-verified.json'), JSON.stringify({
    schemaVersion: 1, releaseSha: plan.previousRevision, archive: { bytes: body.length, sha256 },
    rootAccepted: true, verifiedOutsideVps: true, historyVerifiedOutsideVps: true, retainedForRecovery: true,
    allListedFilesCopied: true, allCopiedHashesMatched: true, allEntryMetadataMatched: true, sourceBeforeAfterExact: true,
    localEvidenceIsCI: false, offsitePgRestoreListExitCode: 0
  }));
  state.options.prepare = () => ({ ...prepare(), reference: archiveReference(operator, adapter) });
  const python = process.platform === 'win32' ? 'python' : 'python3';
  state.options.run = (exe, args, options) => {
    if (exe !== 'python' || !args.includes('-I')) return run(exe, args, options);
    state.calls.push({ tool: args[3], args, options });
    return nativeRun(python, args, options);
  };
  state.options.stream = async (exe, args, target, options) => {
    state.calls.push({ tool: 'delta', args, options });
    const pin = args.at(-1).match(/([a-f0-9]{64}) \| gzip -1/)[1];
    const encoded = spawnSync(python, ['-IB', join(state.directory(), 'deploy-stopped-delta.py'), 'send',
      join(state.directory(), 'stopped.idx'), pin], { input: body });
    assert.equal(encoded.status, 0);
    writeFileSync(target, gzipSync(encoded.stdout), { flag: 'wx' });
  };
  return { ...state, adapter, operator, reference };
}

test('verifies the pinned reference before stopping, reconstructs a full TAR and checks it before install', async t => {
  const { config } = fixture(t);
  const { options, calls, logs, reference } = referencedDelivery(config);
  await deploy(config, options);
  const order = [c => c.tool === 'index', c => c.options.input?.includes('  stopped.idx\n'),
    c => c.args.at(-1).includes('--execute backup '), c => c.tool === 'delta',
    c => c.tool === 'rebuild', c => c.tool === 'python', c => c.args.at(-1).includes('--execute install ')]
    .map(match => calls.findIndex(match));
  assert.ok(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])));
  assert.ok(!calls.some(c => c.tool === 'scp.exe' && c.args.includes(reference)));
  assert.match(calls[order[3]].args.at(-1), /set -o pipefail; tar .* \| python3 -IB .*deploy-stopped-delta\.py.* send /);
  assert.ok(logs.some(line => line.includes('24 reused of 24 TAR bytes')));
  const evidence = JSON.parse(readFileSync(join(config.root, 'out/deployment-installed.json'))).evidence;
  assert.deepEqual(readFileSync(join(evidence, 'stopped.tar')), readFileSync(reference));
  assert.ok(!existsSync(join(evidence, 'stopped.delta.gz')));
});

test('refuses escaped paths, unrelated revisions and changed archive contents before stopping', async t => {
  const { config } = fixture(t);
  const { adapter, operator, reference, options, calls } = referencedDelivery(config);
  const transferred = { ...operator, historyProfile: 'offsite-manual-20260922-v1' };
  assert.equal(archiveReference(transferred, adapter).sha256, operator.stoppedArchive.sha256);
  assert.equal(archiveReference({}, adapter), undefined);
  assert.throws(() => archiveReference({ ...operator, expectedPreviousRevision: sha }, adapter));
  assert.throws(() => archiveReference({ ...operator, stoppedArchive: { ...operator.stoppedArchive, directory: '../other' } }, adapter));
  writeFileSync(reference, Buffer.alloc(24));
  assert.throws(() => archiveReference(transferred, adapter), /Independent rollback archive changed/);
  await assert.rejects(deploy(config, options), /Previous recovery archive differs/);
  assert.ok(!calls.some(c => c.args.at(-1).includes('--execute ')));
});

test('rejects damaged delta without retrying as a full copy or installing', async t => {
  const { config } = fixture(t);
  const { options, calls } = referencedDelivery(config);
  options.stream = async (exe, args, target) => writeFileSync(target, gzipSync('broken'));
  await assert.rejects(deploy(config, options), /Unexpected stopped transfer/);
  assert.ok(calls.some(c => c.args.at(-1).includes('--execute abort ')));
  assert.ok(!calls.some(c => c.args.at(-1).includes('--execute install ')));
});

test('a failed stopped-backup stream aborts before installation and retains the recovery point', async t => {
  const { config } = fixture(t);
  const state = harness(config, call => call.tool === 'stream');
  await assert.rejects(deploy(config, state.options), /native exit 24/);
  assert.ok(state.calls.some(call => call.args.at(-1).includes('--execute abort ')));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute install ')));
  assert.ok(!state.calls.some(call => call.options.input?.includes('HALT_AFTER_READINESS_FAILURE')));
  assert.ok(!existsSync(state.directory()));
  const evidence = state.logs.find(line => line.startsWith('Private recovery evidence: ')).slice('Private recovery evidence: '.length);
  assert.ok(existsSync(join(evidence, 'stopped-before.json')));
});

test('keeps the failed backup checkpoint in the receipt separately from a rejected abort', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const original = state.options.run;
  state.options.run = (executable, args, options) => {
    const command = args.at(-1);
    if (command.includes('--execute backup ')) {
      throw Object.assign(new Error('synthetic backup failure'), {
        status: 45, stderr: 'Deployment failure checkpoint: phase=backup check=active-history-proof line=380 exit=45\n'
          + config.remoteEnv.PAYPLANNER_WEBPUSH_PRIVATE_KEY,
      });
    }
    if (command.includes('--execute abort ')) {
      throw Object.assign(new Error('synthetic abort failure'), {
        status: 47, stderr: 'Deployment failure checkpoint: phase=abort check=service-inactive line=430 exit=47',
      });
    }
    return original(executable, args, options);
  };
  await assert.rejects(deploy(config, state.options), /phase=backup check=active-history-proof/);
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute install ')));
  assert.ok(state.logs.some(line => line.includes('phase=abort check=service-inactive')));
  const evidence = state.logs.find(line => line.startsWith('Private recovery evidence: ')).slice('Private recovery evidence: '.length);
  const receipt = JSON.parse(readFileSync(join(evidence, 'delivery-failure.json'), 'utf8'));
  assert.match(receipt.error, /phase=backup check=active-history-proof/);
  assert.doesNotMatch(receipt.error, /phase=abort|synthetic-vapid-private-value/);
  assert.equal(receipt.installAttempted, false);
  assert.equal(receipt.automaticDatabaseRestore, false);
});

test('an incomplete gzip stream aborts before the backup can qualify', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  state.options.stream = async (_executable, _args, destination) => {
    writeFileSync(destination, gzipSync('synthetic stopped backup').subarray(0, -4));
  };
  await assert.rejects(deploy(config, state.options), /unexpected end of file/i);
  assert.ok(state.calls.some(call => call.args.at(-1).includes('--execute abort ')));
  assert.ok(!state.calls.some(call => call.tool === 'python' || call.args.at(-1).includes('--execute install ')));
});

test('native dump-list or local archive verification failure cannot authorise installation', async t => {
  const { config } = fixture(t);
  const state = harness(config, call => call.tool === 'python');
  await assert.rejects(deploy(config, state.options), /synthetic failure/);
  assert.ok(state.calls.some(call => call.args.at(-1).includes('--execute abort ')));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute install ')));
  assert.ok(!existsSync(state.directory()));
});

test('an unbound verifier adoption cannot substitute for the trusted offsite caller', async t => {
  const { config } = fixture(t);
  const state = harness(config);
  const original = state.options.run;
  state.options.run = (executable, args, options) => {
    const output = original(executable, args, options);
    if (executable === 'python') {
      const result = JSON.parse(readFileSync(args.at(-1), 'utf8'));
      result.rootAccepted = true;
      writeFileSync(args.at(-1), JSON.stringify(result));
    }
    return output;
  };
  await assert.rejects(deploy(config, state.options));
  assert.ok(state.calls.some(call => call.args.at(-1).includes('--execute abort ')));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute install ')));
});

test('after an attempted installation, failure halts the exact new revision instead of starting old code', async t => {
  const { config } = fixture(t);
  const state = harness(config, call => call.args.at(-1).includes('--execute install '));
  await assert.rejects(deploy(config, state.options));
  const halt = state.calls.find(call => call.options.input?.includes('HALT_AFTER_READINESS_FAILURE'));
  assert.ok(halt);
  assert.match(halt.options.input, /systemctl stop payplanner\.service/);
  assert.ok(!halt.options.input.includes('systemctl start'));
  assert.ok(!halt.options.input.includes('pg_restore'));
  assert.ok(!state.calls.some(call => call.args.at(-1).includes('--execute abort ')));
});

test('guarded halt refuses invalid revision or digest identities', () => {
  const record = { releaseSha: sha, previousRevision: 'b'.repeat(40), expectedApiSha256: 'c'.repeat(64), expectedPreviousApiSha256: 'd'.repeat(64) };
  assert.match(haltCommand(record), /flock -n 9/);
  assert.match(haltCommand(record), /Unexpected deployment identity/);
  for (const name of Object.keys(record)) assert.throws(() => haltCommand({ ...record, [name]: 'main;exit 0' }));
});

function haltFixture(t) {
  const { config } = fixture(t);
  mkdirSync(join(config.root, 'out/be'));
  const api = Buffer.from('qualified api fixture');
  writeFileSync(join(config.root, 'out/be/PayPlanner.Api.dll'), api);
  // Explicit synthetic function input, never a locally forged CLI/runner context.
  config.childEnv = { ...config.childEnv, COMPUTERNAME: 'XSENUS', GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'Xsenus/PayPlanner', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push',
    GITHUB_WORKFLOW_REF: 'Xsenus/PayPlanner/.github/workflows/deploy.yml@refs/heads/main',
    GITHUB_JOB: 'deploy', GITHUB_SHA: sha, GITHUB_WORKFLOW_SHA: sha, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', OUT_DIR: 'out',
    ARTIFACT_NEEDS_JSON: JSON.stringify({ frontend: { result: 'success', outputs: { 'frontend-artifact-id': 'xsenus-local-v1:'+'1'.repeat(64) } },
      'backend-format': { result: 'success', outputs: {} },
      backend: { result: 'success', outputs: { 'backend-artifact-id': 'xsenus-local-v1:'+'2'.repeat(64), 'manifest-sha': '3'.repeat(64) } } }) };
  const record = { releaseSha: sha, previousRevision: 'b'.repeat(40), runId: '123', runAttempt: '1',
    expectedApiSha256: createHash('sha256').update(api).digest('hex'), expectedPreviousApiSha256: 'd'.repeat(64) };
  const path = join(config.root, 'out/deployment-installed.json');
  writeFileSync(path, JSON.stringify(record));
  return { config, record, path };
}

test('readiness HALT rejects another run, attempt, revision or API before authentication', async t => {
  for (const [name, value] of [['runId', '999'], ['runAttempt', '2'], ['releaseSha', 'b'.repeat(40)], ['expectedApiSha256', 'e'.repeat(64)]]) {
    await t.test(name, async child => {
      const { config, record, path } = haltFixture(child);
      writeFileSync(path, JSON.stringify({ ...record, [name]: value }));
      const state = harness(config);
      await assert.rejects(haltDeployment(config, state.options));
      assert.equal(state.calls.length, 0);
      assert.equal(state.directory(), undefined);
    });
  }
});

test('readiness HALT requires a matching pinned host and cleans its temporary credential', async t => {
  const { config } = haltFixture(t);
  const state = harness(config);
  await haltDeployment(config, state.options);
  const halt = state.calls.find(call => call.options.input?.includes('HALT_AFTER_READINESS_FAILURE'));
  assert.ok(halt);
  assert.equal(state.calls[0].tool, 'ssh-keyscan.exe');
  assert.ok(!state.calls.some(call => call.tool === 'scp.exe'));
  assert.ok(!halt.options.input.includes('systemctl start'));
  assert.ok(!halt.options.input.includes('pg_restore'));
  assert.ok(!existsSync(state.directory()));
});

test('readiness HALT propagates a native SSH failure without retaining the credential', async t => {
  const { config } = haltFixture(t);
  const state = harness(config, call => call.options.input?.includes('HALT_AFTER_READINESS_FAILURE'));
  await assert.rejects(haltDeployment(config, state.options), /native exit 23/);
  assert.ok(!existsSync(state.directory()));
});

test('offsite recovery data denies broad read access as well as broad write access', () => {
  const path = resolve('D:/PayPlannerOffsiteBackups');
  const sid = 'S-1-5-21-123-456-789-1001';
  const report = { sid, items: [{ path, owner: sid, reparse: false, directory: true, fixed: true, format: 'NTFS', streams: [],
    rules: [{ sid, rights: 2032127, allow: true, inheritOnly: false }] }] };
  validatePrivateRecovery(report, [path], path);
  report.items[0].rules.push({ sid: 'S-1-1-0', rights: 1, allow: true, inheritOnly: false });
  assert.throws(() => validatePrivateRecovery(report, [path], path), /another Windows account/);
});

test('native backup streaming writes exact bytes with bounded memory and propagates failure', async t => {
  const { root } = fixture(t);
  const path = join(root, 'native-stream.bin');
  await nativeStream(process.execPath, ['-e', 'process.stdout.write(Buffer.alloc(2*1024*1024, 42))'], path);
  assert.deepEqual(readFileSync(path), Buffer.alloc(2*1024*1024, 42));
  const partial = join(root, 'native-partial.bin');
  await assert.rejects(nativeStream(process.execPath, ['-e', 'process.stdout.write("partial");process.stderr.write("private failure");process.exit(7)'], partial),
    error => error.status === 7 && error.stderr === 'private failure');
  assert.equal(readFileSync(partial, 'utf8'), 'partial');
  await assert.rejects(nativeStream(process.execPath, ['-e', 'process.exit(0)'], partial), { code: 'EEXIST' });
  const timedOut = join(root, 'timed-out.bin');
  await assert.rejects(nativeStream(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], timedOut, { timeout: 100 }),
    /Native backup stream timed out/);
});

test('changed history, security-center or corrections evidence after Linux preflight cannot reach archive upload', async t => {
  for (const name of ['deploy-history-archive.py', 'deploy-history-archive.test.py',
    'deployment-baseline-1.14.978-installed.json', 'deployment-baseline-security-center.json', 'deployment-baseline-1.14.979-installed.json',
    'deployment-baseline-1.14.980-installed.json', 'deployment-baseline-1.14.981-installed.json', 'deployment-baseline-1.14.982-installed.json',
    'deployment-baseline-1.14.982-881005871-installed.json',
    'deployment-baseline-1.14.983-installed.json',
    'deployment-baseline-1.14.983-fe10d3ced-installed.json',
    'deployment-baseline-1.14.983-046ee33af-installed.json',
    'deployment-baseline-1.14.983-9b91fa9ee-installed.json',
    'deployment-baseline-1.14.984-installed.json',
    'deployment-baseline-1.14.985-installed.json',
    'deployment-baseline-1.14.986-installed.json',
    'deployment-baseline-1.14.987-installed.json',
    'deployment-baseline-1.14.988-installed.json',
    'deployment-baseline-1.14.989-installed.json',
    'deployment-baseline-1.14.990-installed.json',
    'deployment-baseline-1.14.991-installed.json',
    'deployment-baseline-1.14.992-installed.json',
    'deployment-baseline-1.14.993-installed.json',
    'deployment-baseline-1.14.994-installed.json',
    'deployment-baseline-1.14.995-installed.json',
    'deployment-baseline-1.14.996-installed.json',
    'deployment-baseline-1.14.1000-installed.json',
    'deployment-baseline-1.14.1001-installed.json',
    'deployment-baseline-1.14.1002-installed.json',
    'deployment-baseline-1.14.1007-installed.json',
    'deployment-baseline-1.14.1008-installed.json',
    'deployment-baseline-1.14.1009-installed.json',
    'deployment-baseline-1.14.1010-installed.json',
    'deployment-baseline-1.14.1011-installed.json',
    'deployment-baseline-1.14.1012-installed.json',
    'deployment-baseline-1.14.1013-installed.json',
    'deployment-baseline-invoice-receipts.json', 'deploy-invoice-receipts-review.json', 'deploy-invoice-receipts-delta.json',
    'deployment-baseline-corrections.json', 'deploy-corrections-review.json', 'deploy-corrections-delta.json',
    'deploy-security-center-review.json', 'deploy-security-center-delta.json']) {
    await t.test(name, async child => {
      const { config } = fixture(child);
      const state = harness(config, call => {
        if (call.options.input?.includes('test "$(uname -s)" = Linux')) writeFileSync(join(config.root, 'scripts', name), 'changed');
        return false;
      });
      await assert.rejects(deploy(config, state.options), /deployment input changed/);
      assert.ok(!state.calls.some(call => call.args.includes(config.archive)));
      assert.ok(!existsSync(state.directory()));
    });
  }
});

test('native failures redact secret output and still remove private credentials', async t => {
  const { config } = fixture(t);
  const state = harness(config, call => call.args.at(-1).includes('--execute install '));
  await assert.rejects(deploy(config, state.options), error => error.message.includes('[redacted]') && !error.message.includes(config.remoteEnv.PAYPLANNER_WEBPUSH_PRIVATE_KEY));
  assert.ok(!existsSync(state.directory()));
  assert.ok(!state.logs.join('\n').includes(config.remoteEnv.PAYPLANNER_WEBPUSH_PRIVATE_KEY));
});

test('connection ignores ambient SSH configuration and requires exactly the pinned identity', t => {
  const { config } = fixture(t);
  const args = connectionArguments(config, join(config.temporaryRoot, 'folder with spaces'));
  for (const value of ['NUL', 'StrictHostKeyChecking=yes', 'BatchMode=yes', 'IdentitiesOnly=yes', 'PasswordAuthentication=no', 'HostKeyAlias=payplanner-vps']) assert.ok(args.includes(value));
  assert.ok(args.some(value => value.startsWith('UserKnownHostsFile="') && value.endsWith('"')));
});

test('private directory ACL is applied before returning any location for secret writes', t => {
  const { config } = fixture(t);
  const calls = [];
  const directory = createPrivateDirectory(config, (executable, args) => {
    calls.push({ executable, args });
    assert.ok(!existsSync(join(args[0] ?? '', 'identity')));
    return executable.endsWith('whoami.exe') ? '"user","S-1-5-21-123-456-789-1001"' : '';
  });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.includes('/inheritance:r'));
  assert.ok(calls[1].args.includes('*S-1-5-21-123-456-789-1001:(OI)(CI)F'));
  assert.ok(calls[1].args.includes('*S-1-5-18:(OI)(CI)F'));
});

test('ACL failure removes its empty directory and fails closed', t => {
  const { config } = fixture(t);
  let directory;
  assert.throws(() => createPrivateDirectory(config, (executable, args) => {
    if (executable.endsWith('whoami.exe')) return '"user","S-1-5-21-123-456-789-1001"';
    directory = args[0]; throw new Error('ACL failure');
  }), /ACL failure/);
  assert.ok(directory && !existsSync(directory));
});

test('redaction covers complete and split private-key lines', () => {
  assert.ok(!redact(key + 'synthetic-private-material-only', [key]).includes('synthetic-private-material-only'));
});

test('native execution captures stderr without echoing it before redaction', () => {
  const moduleUrl = pathToFileURL(resolve('scripts/windows-vps-deploy.mjs')).href;
  const probe = `import { nativeRun } from ${JSON.stringify(moduleUrl)}; try { nativeRun(process.execPath, ['-e', 'process.stderr.write("synthetic-sensitive-stderr");process.exit(7)']); } catch { console.log('captured'); }`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.trim(), 'captured');
});

test('native Windows ACL setup succeeds on an isolated empty directory', { skip: process.platform !== 'win32' }, t => {
  const { config } = fixture(t);
  config.systemRoot = process.env.SystemRoot || 'C:/Windows';
  config.childEnv = { ...process.env };
  const directory = createPrivateDirectory(config, nativeRun);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const acl = nativeRun(join(config.systemRoot, 'System32/icacls.exe'), [directory], { env: config.childEnv });
  assert.ok(!acl.includes('(I)'), 'The private directory must not retain inherited permissions');
});
