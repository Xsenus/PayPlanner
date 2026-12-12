import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const artifactName = /^backend-shard-(0|[1-9][0-9]*)-([1-9][0-9]*)$/;
const revisionPattern = /^[a-f0-9]{40}$/;
const selectionPath = 'backend-shard-artifacts.json';

// On pull_request GitHub tests a temporary merge, but identifies the
// workflow's artifacts by the contributor's head. Bind both to the actual
// checkout before accepting a single artifact. Push runs have one revision.
export function artifactRevision(env, readEvent, readCheckout) {
  const { GITHUB_SHA: revision, GITHUB_EVENT_NAME: eventName, GITHUB_REF: ref } = env;
  assert.match(revision ?? '', revisionPattern);
  if (eventName !== 'pull_request') return revision;
  const { number, pull_request: pr } = readEvent();
  assert.ok(Number.isSafeInteger(number) && number > 0, 'Missing pull request number');
  assert.equal(ref, `refs/pull/${number}/merge`, 'Unexpected pull request merge ref');
  assert.match(pr?.base?.sha ?? '', revisionPattern);
  assert.match(pr?.head?.sha ?? '', revisionPattern);
  assert.deepEqual(readCheckout(), [revision, pr.base.sha, pr.head.sha],
    'Tested merge must contain the exact base and pull request head in order');
  return pr.head.sha;
}

export function selectShardArtifacts(artifacts, { width, runId, attempt, revision }) {
  assert.ok([4, 8, 12, 16].includes(width), 'Unsupported shard count');
  const selected = new Array(width);
  const names = new Set();
  const ids = new Set();
  for (const artifact of artifacts) {
    if (!artifact.name.startsWith('backend-shard-')) continue;
    const match = artifactName.exec(artifact.name);
    assert.ok(match, 'Malformed shard artifact name');
    const shard = Number(match[1]), producerAttempt = Number(match[2]);
    assert.ok(shard < width && producerAttempt <= attempt, 'Shard or attempt is outside the current plan');
    assert.equal(artifact.workflow_run?.id, runId, 'Shard artifact belongs to another run');
    assert.equal(artifact.workflow_run?.head_sha, revision, 'Shard artifact belongs to another revision');
    if (artifact.expired === true) continue;
    assert.equal(artifact.expired, false);
    assert.ok(Number.isSafeInteger(artifact.id) && artifact.id > 0 && !names.has(artifact.name) && !ids.has(artifact.id),
      'Ambiguous shard artifact');
    assert.match(artifact.digest ?? '', /^sha256:[a-f0-9]{64}$/, 'Missing shard artifact digest');
    names.add(artifact.name);
    ids.add(artifact.id);
    if (!selected[shard] || selected[shard].attempt < producerAttempt) {
      selected[shard] = { name: artifact.name, id: artifact.id, attempt: producerAttempt };
    }
  }
  for (let shard = 0; shard < width; shard++) assert.ok(selected[shard], `Missing artifact for shard ${shard}`);
  return selected;
}

export function stageShardArtifacts(root, selected) {
  const expected = selected.map((artifact, shard) => {
    assert.equal(artifact.name, `backend-shard-${shard}-${artifact.attempt}`);
    assert.match(artifact.name, artifactName);
    return artifact.name;
  });
  assert.deepEqual(readdirSync(root).sort(), expected.toSorted(), 'Unexpected downloaded shard artifacts');
  for (const [shard, name] of expected.entries()) {
    const path = join(root, name);
    assert.ok(lstatSync(path).isDirectory(), 'Expected an ordinary shard artifact directory');
    renameSync(path, join(root, `shard-${shard}`));
  }
}

async function listRunArtifacts(runId, token) {
  assert.ok(token, 'Read-only Actions access required');
  const headers = {
    Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
  };
  const artifacts = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/Xsenus/PayPlanner/actions/runs/${runId}/artifacts?per_page=100&page=${page}`;
    const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    assert.equal(response.status, 200, 'Unable to read current-run artifact identities');
    const result = await response.json();
    artifacts.push(...result.artifacts);
    if (result.artifacts.length < 100) return artifacts;
  }
}

async function main() {
  const operation = process.argv[2];
  if (operation === 'stage') {
    stageShardArtifacts('test-results', JSON.parse(readFileSync(selectionPath, 'utf8')));
    return;
  }
  assert.equal(operation, 'select');
  assert.equal(process.env.GITHUB_REPOSITORY, 'Xsenus/PayPlanner');
  const { GITHUB_SHA: revision, GITHUB_RUN_ID: rawRun, GITHUB_RUN_ATTEMPT: rawAttempt } = process.env;
  assert.match(revision ?? '', revisionPattern);
  assert.match(rawRun ?? '', /^[1-9][0-9]{0,14}$/);
  assert.match(rawAttempt ?? '', /^[1-9][0-9]{0,5}$/);
  const runId = Number(rawRun), attempt = Number(rawAttempt);
  const plan = JSON.parse(readFileSync('test-plan.json', 'utf8'));
  assert.equal(plan.Revision, revision);
  const artifacts = await listRunArtifacts(runId, process.env.GH_TOKEN);
  const expectedHead = artifactRevision(process.env,
    () => JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
    () => execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { encoding: 'utf8' }).trim().split(/\s+/));
  const selected = selectShardArtifacts(artifacts, { width: plan.ShardCount, runId, attempt, revision: expectedHead });
  writeFileSync(selectionPath, JSON.stringify(selected), { flag: 'wx' });
  appendFileSync(process.env.GITHUB_OUTPUT, `artifact-ids=${selected.map(artifact => artifact.id).join(',')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
