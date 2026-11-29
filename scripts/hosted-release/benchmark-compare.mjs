import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = 'benchmark-evidence';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const widths = [4, 16];
const plans = widths.map(width => read(join(root, String(width), 'test-plan.json')));
const [four, sixteen] = plans;

assert.equal(four.Revision, process.env.GITHUB_SHA);
assert.equal(sixteen.Revision, four.Revision);
assert.deepEqual(sixteen.Artifacts, four.Artifacts);
assert.deepEqual(sixteen.Timings, four.Timings);
assert.deepEqual(sixteen.Execution, four.Execution);
const catalogue = plan => plan.Cases.map(({ Id, FullyQualifiedName, DisplayName }) => [Id, FullyQualifiedName, DisplayName]);
assert.deepEqual(catalogue(sixteen), catalogue(four));

const measurements = widths.map((width, index) => {
  const path = join(root, String(width));
  const plan = plans[index];
  assert.equal(plan.ShardCount, width);
  const qualification = read(join(path, 'aggregate-qualification.json'));
  assert.equal(qualification.Qualified, true);
  assert.equal(qualification.CaseCount, plan.Cases.length);
  const runs = Array.from({ length: width }, (_, shard) => read(join(path, 'results', `shard-${shard}`, 'run.json')));
  const started = runs.map(run => Date.parse(run.StartedUtc));
  const finished = runs.map(run => Date.parse(run.FinishedUtc));
  assert.ok(runs.every((run, shard) => run.Revision === plan.Revision
    && run.ManifestSha256 === qualification.ManifestSha256 && run.Shard === shard
    && run.ExitCode === 0 && run.Suite === 'all' && started[shard] <= finished[shard]));
  return {
    width,
    manifestSha256: qualification.ManifestSha256,
    wallSeconds: (Math.max(...finished) - Math.min(...started)) / 1000,
    overlapSeconds: (Math.min(...finished) - Math.max(...started)) / 1000,
    shardSeconds: runs.map((_, shard) => (finished[shard] - started[shard]) / 1000),
  };
});
const results = {
  revision: four.Revision,
  timingMethods: four.Timings.length,
  cases: four.Cases.length,
  assemblySha256: four.Artifacts.find(row => row.Path === four.AssemblyPath).Sha256,
  measurements,
};
writeFileSync(join(root, 'comparison.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify(results, null, 2));
