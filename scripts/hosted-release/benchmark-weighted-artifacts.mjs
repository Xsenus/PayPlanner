import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { selectShardArtifacts } from './shard-artifacts.mjs';
import { verifyFile } from './transfer.mjs';

const env = process.env;
assert.equal(env.GITHUB_REPOSITORY, 'Xsenus/PayPlanner');
verifyFile('test-plan.json', env.EXPECTED_MANIFEST_SHA.toLowerCase());
const plan = JSON.parse(readFileSync('test-plan.json', 'utf8'));
assert.equal(plan.Revision, env.SOURCE_REVISION);
assert.equal(plan.ShardCount, 16);
assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/);
assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]{0,14}$/);
assert.match(env.GITHUB_RUN_ATTEMPT, /^[1-9][0-9]{0,5}$/);

const { artifacts } = JSON.parse(readFileSync('weighted-artifacts.json', 'utf8'));
const selected = selectShardArtifacts(artifacts, {
  width: plan.ShardCount, runId: Number(env.GITHUB_RUN_ID),
  attempt: Number(env.GITHUB_RUN_ATTEMPT), revision: env.GITHUB_SHA,
});
writeFileSync('backend-shard-artifacts.json', JSON.stringify(selected), { flag: 'wx' });
appendFileSync(env.GITHUB_OUTPUT, 'artifact-ids=' + selected.map(row => row.id).join(',') + '\n');
