import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseWorkflow } from '../validate-deploy-workflow.mjs';
import { verifyArtifactId, verifyFile } from './transfer.mjs';
import { artifactRevision, selectShardArtifacts, stageShardArtifacts } from './shard-artifacts.mjs';
import { validateHostedRelease } from './validate.mjs';

function workflows() {
  return Object.fromEntries(Object.entries({
    entry: '.github/workflows/deploy.yml',
    checks: '.github/workflows/release-checks.yml',
    shard: '.github/workflows/release-shard.yml',
    legacy: 'scripts/fixtures/deploy-xsenus.yml',
  }).map(([role, path]) => [role, parseWorkflow(readFileSync(path, 'utf8'))]));
}

test('the release entry, hosted checks and hosted shard preserve the deployment contract', () => {
  const result = validateHostedRelease(workflows());
  assert.equal(result.valid, true);
  assert.deepEqual(result.deployNeeds, ['frontend', 'backend-format', 'backend']);
  assert.deepEqual(result.artifacts, [
    '${{ needs.backend.outputs.backend-artifact-id }}',
    '${{ needs.frontend.outputs.frontend-artifact-id }}',
  ]);
  assert.equal(result.windowsWorkers, 16);
});

const weakenings = [
  ['add an untrusted PR trigger', data => { data.entry.on.pull_request = {}; }],
  ['enable access checks on a feature branch', data => { data.entry.jobs['deploy-access'].if = 'success()'; }],
  ['raise the TypeScript heap beyond its tested limit', data => {
    data.checks.jobs.frontend.steps.find(row => row.name === 'Typecheck FE').env.NODE_OPTIONS = '--max-old-space-size=4096';
  }],
  ['give other checks the TypeScript heap', data => {
    data.checks.jobs.frontend.steps.find(row => row.name === 'Lint FE').env = { NODE_OPTIONS: '--max-old-space-size=2560' };
  }],
  ['run the hosted worker on XSENUS', data => { data.shard.jobs.shard['runs-on'] = ['self-hosted']; }],
  ['omit the measured WAL profile on a backend group', data => {
    const step = data.shard.jobs.shard.steps.find(row => row.name === 'Verify the disposable PostgreSQL 17 instance');
    step.run = step.run.replace(' -ShardWalProfile', '');
  }],
  ['change the PostgreSQL profile of the independent restored browser gate', data => {
    const step = data.checks.jobs['backend-browser'].steps.find(row => row.name === 'Verify disposable PostgreSQL 17');
    step.run += ' -ShardWalProfile';
  }],
  ['export secrets to a reusable workflow', data => { data.entry.jobs['backend-format'].secrets = 'inherit'; }],
  ['allow an unbound runtime download', data => {
    delete data.shard.jobs.shard.steps.find(step => step.name === 'Download exact compiled test runtime').with['artifact-ids'];
  }],
  ['download a backend archive from a different run', data => {
    data.entry.jobs['backend-build'].steps.find(step => step.name === 'Import the backend archive from this release run').with['run-id'] = '1';
  }],
  ['omit the runtime artifact retention', data => {
    delete data.checks.jobs['backend-build'].steps.find(step => step.id === 'runtime-upload').with['retention-days'];
  }],
  ['accept a runtime from another producer', data => {
    const step = data.checks.jobs['backend-union'].steps.find(row => row.name === 'Download exact compiled test runtime');
    step.with['artifact-ids'] = '1234';
  }],
  ['omit the SHA-256 check for the backend archive', data => {
    const step = data.checks.jobs.package.steps.find(row => row.id === 'package');
    step.run = step.run.replace(/.* verify backend\.tar\.gz .+\n/, '');
  }],
  ['allow deployment before hosted checks finish', data => { data.entry.jobs.deploy.needs.splice(1, 1); }],
  ['cancel the delivery before its guarded abort has a time budget', data => { data.entry.jobs.deploy['timeout-minutes'] = '30'; }],
  ['skip a mandatory compile or formatting command', data => { data.checks.jobs['backend-format'].steps.pop(); }],
  ['reduce the heap available for all migration style diagnostics', data => {
    const style = data.checks.jobs['backend-format'].steps.find(step => step.name === 'Verify all Migrations style formatting');
    style.env.DOTNET_GCHeapHardLimit = '240000000';
  }],
  ['change the reviewed backend compiler profile', data => {
    data.checks.jobs['backend-build'].steps.find(step => step.name === 'Build backend with analyzers').env.DOTNET_PROCESSOR_COUNT = '4';
  }],
  ['package a partial backend test union', data => { data.checks.jobs['backend-union'].needs.pop(); }],
  ['schedule backend tests before the shared runtime is built', data => { data.checks.jobs['backend-test'].needs.pop(); }],
  ['omit the measured exclusive-load planning profile', data => {
    const step = data.checks.jobs['backend-build'].steps.find(row => row.name === 'Discover complete backend test plan');
    step.run = step.run.replace(' --planning exclusive-load', '');
  }],
  ['omit a worker from the required matrix', data => { data.checks.jobs['backend-test'].strategy.matrix.shard.pop(); }],
  ['download shard results without the exact artifact IDs', data => {
    delete data.checks.jobs['backend-union'].steps.find(step => step.name === 'Download the exact shard results').with['artifact-ids'];
  }],
  ['skip package qualification for the exact delivered files', data => { data.entry.jobs.deploy.steps = data.entry.jobs.deploy.steps.filter(step => !step.name.startsWith('Match the package manifest')); }],
  ['allow an error to turn into a passing job', data => { data.shard.jobs.shard.steps[0]['continue-on-error'] = true; }],
  ['disconnect diagnostics from the exact test step', data => {
    const step = data.shard.jobs.shard.steps.find(row => row.name === 'Report bounded execution diagnostics');
    step.env.PAYPLANNER_SHARD_OUTCOME = 'success';
  }],
];
for (const [name, modify] of weakenings) test(`reject ${name}`, () => {
  const data = workflows();
  modify(data);
  assert.throws(() => validateHostedRelease(data));
});

test('the archive download requires one exact numeric artifact ID', () => {
  assert.doesNotThrow(() => verifyArtifactId('4658611739'));
  for (const value of [undefined, '', '0', '01', ' 123', '123,456', '*', 'backend-1', '1e3']) {
    assert.throws(() => verifyArtifactId(value), /one exact artifact ID/);
  }
});

test('transport rejects changed bytes before unpacking or retaining them', t => {
  const root = mkdtempSync(join(tmpdir(), 'payplanner-hosted-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'package.tar.gz');
  const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  writeFileSync(path, 'abc');
  assert.doesNotThrow(() => verifyFile(path, digest));
  writeFileSync(path, 'abd');
  assert.throws(() => verifyFile(path, digest), /differs/);
});

const artifactContext = { width: 16, runId: 245, attempt: 2, revision: 'c'.repeat(40) };
function artifact(shard, attempt = 1) {
  return {
    id: 100 + shard + attempt * 16,
    name: `backend-shard-${shard}-${attempt}`, expired: false, digest: 'sha256:' + 'd'.repeat(64),
    workflow_run: { id: artifactContext.runId, head_sha: artifactContext.revision },
  };
}

test('pull request artifacts use only the exact second parent of the tested merge', () => {
  const base = 'b'.repeat(40), head = artifactContext.revision, merge = 'a'.repeat(40);
  const env = { GITHUB_SHA: merge, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/42/merge' };
  const event = () => ({ number: 42, pull_request: { base: { sha: base }, head: { sha: head } } });
  const checkout = () => [merge, base, head];
  const revision = artifactRevision(env, event, checkout);
  assert.equal(revision, head);
  const items = Array.from({ length: 16 }, (_, shard) => artifact(shard));
  assert.equal(selectShardArtifacts(items, { ...artifactContext, revision }).length, 16);
  items[3].workflow_run.head_sha = merge;
  assert.throws(() => selectShardArtifacts(items, { ...artifactContext, revision }), /another revision/);
  for (const parents of [[merge, head, base], [merge, base], [base, base, head],
    [merge, base, 'f'.repeat(40)], [merge, 'f'.repeat(40), head], [merge, base, head, base]]) {
    assert.throws(() => artifactRevision(env, event, () => parents), /exact base/);
  }
  assert.throws(() => artifactRevision({ ...env, GITHUB_REF: 'refs/pull/41/merge' }, event, checkout), /merge ref/);
  assert.throws(() => artifactRevision(env, () => ({ number: 42 }), checkout));
  assert.throws(() => artifactRevision(env, () => ({}), checkout), /number/);
});

test('push and manual release workflows always require their exact checkout revision', () => {
  const unexpected = () => assert.fail('No pull request metadata expected');
  for (const event of ['push', 'workflow_dispatch']) {
    assert.equal(artifactRevision({ GITHUB_EVENT_NAME: event, GITHUB_SHA: artifactContext.revision },
      unexpected, unexpected), artifactContext.revision);
  }
});

test('one exact artifact per shard survives a partial retry with double-digit shards', t => {
  const artifacts = Array.from({ length: artifactContext.width }, (_, shard) => artifact(shard));
  artifacts.push(artifact(10, 2), { ...artifact(5, 2), expired: true }, { name: 'frontend-2' });
  const selected = selectShardArtifacts(artifacts.reverse(), artifactContext);
  assert.equal(selected.length, artifactContext.width);
  assert.equal(selected[10].id, artifact(10, 2).id);
  assert.equal(selected[5].id, artifact(5, 1).id);
  const root = mkdtempSync(join(tmpdir(), 'payplanner-shard-artifacts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const { name } of selected) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, 'run.json'), name);
  }
  assert.throws(() => stageShardArtifacts(root, selected.slice(0, -1)), /Unexpected downloaded shard artifacts/);
  stageShardArtifacts(root, selected);
  assert.equal(readdirSync(root).length, artifactContext.width);
  assert.equal(readFileSync(join(root, 'shard-10', 'run.json'), 'utf8'), 'backend-shard-10-2');
});

test('unknown, duplicate, cross-run, or missing shard evidence cannot qualify', () => {
  const artifacts = Array.from({ length: artifactContext.width }, (_, shard) => artifact(shard));
  for (const extra of [
    artifact(15),
    artifact(16),
    artifact(0, 3),
    { ...artifact(0, 2), workflow_run: { id: 246, head_sha: artifactContext.revision } },
    { ...artifact(0, 2), workflow_run: { id: 245, head_sha: 'a'.repeat(40) } },
  ]) assert.throws(() => selectShardArtifacts([...artifacts, extra], artifactContext));
  assert.throws(() => selectShardArtifacts(artifacts.slice(0, -1), artifactContext), /Missing artifact for shard 15/);
});
