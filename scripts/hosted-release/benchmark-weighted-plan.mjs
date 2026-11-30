import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { verifyFile } from './transfer.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const sourceFile = 'original-test-plan.json';
verifyFile(sourceFile, process.env.EXPECTED_MANIFEST_SHA);
const base = read(sourceFile);
assert.equal(base.Revision, process.env.SOURCE_REVISION);
assert.equal(base.ShardCount, 16);
assert.equal(base.Cases.length, 20228);
const [mode] = process.argv.slice(2);
const output = 'weighted-timings.json';

if (mode === 'prepare') {
  const reviewed = new Set(base.Execution.ReviewedMethods);
  const classes = new Set(base.Execution.ExclusiveClasses);
  const methods = new Set(base.Execution.ExclusiveMethods);
  const discovered = new Set(base.Cases.map(row => row.FullyQualifiedName));
  assert.deepEqual(new Set(base.Timings.map(row => row.FullyQualifiedName)), discovered);
  const timing = base.Timings.map(row => {
    const name = row.FullyQualifiedName;
    const owner = name.slice(0, name.lastIndexOf('.'));
    const exclusive = !reviewed.has(name) || methods.has(name) || classes.has(owner);
    const ticks = row.AverageTicks * (exclusive ? 2 : 1);
    assert.ok(Number.isSafeInteger(ticks) && ticks > 0);
    return { ...row, AverageTicks: ticks };
  });
  writeFileSync(output, JSON.stringify({
    SchemaVersion: 1, Revision: base.Revision, ManifestSha256: process.env.EXPECTED_MANIFEST_SHA,
    Methods: timing,
  }), { flag: 'wx' });
} else {
  assert.equal(mode, 'verify');
  const candidate = read('test-plan.json');
  assert.equal(candidate.Revision, base.Revision);
  assert.equal(candidate.ShardCount, base.ShardCount);
  assert.equal(candidate.AssemblyPath, base.AssemblyPath);
  assert.deepEqual(candidate.Artifacts, base.Artifacts);
  assert.deepEqual(candidate.Execution, base.Execution);
  assert.deepEqual(candidate.Timings, read(output).Methods);
  const catalogue = p => p.Cases.map(({ Id, FullyQualifiedName, DisplayName }) => ({ Id, FullyQualifiedName, DisplayName }));
  assert.deepEqual(catalogue(candidate), catalogue(base));
  const movedCases = candidate.Cases.filter((row, index) => row.Shard !== base.Cases[index].Shard).length;
  assert.ok(movedCases > 0);
  writeFileSync('weighted-plan-verification.json', JSON.stringify({
    sourceRevision: base.Revision, sourceRun: process.env.SOURCE_RUN, exactCases: base.Cases.length, movedCases,
    assemblySha256: base.Artifacts.find(row => row.Path === base.AssemblyPath).Sha256,
    originalManifestSha256: process.env.EXPECTED_MANIFEST_SHA,
    weightedManifestSha256: read('test-plan.summary.json').ManifestSha256,
  }, null, 2), { flag: 'wx' });
}
