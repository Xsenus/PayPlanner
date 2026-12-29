import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { preparePackage, sha256 } from './prepare-deployment-package.mjs';

const revision = 'a'.repeat(40);
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pp-qualified-package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'be/AppReleases'), { recursive: true });
  mkdirSync(join(root, 'fe/assets'), { recursive: true });
  const files = {
    'be/PayPlanner.Api.dll': 'qualified api', 'be/PayPlanner.Api.Migrations.dll': 'qualified migrations',
    'be/AppReleases/releases.json': '[{"releaseId":"existing","version":"1.14.9"}]',
    'fe/index.html': '<html>qualified</html>', 'fe/assets/русский файл.js': 'nested asset',
    'fe/payplanner-app-cache.js': 'cache', 'fe/payplanner-worker.js': 'worker',
    'fe/payplanner-push-worker.js': 'push', 'fe/deploy-revision.txt': revision + '\n',
  };
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return { root, files };
}

test('inventories every qualified byte, including nested unicode assets, and packs only explicit ordinary files', t => {
  const { root, files } = fixture(t);
  mkdirSync(join(root, 'deploy'));
  writeFileSync(join(root, 'deploy/not-an-application.sh'), 'not part of package');
  const manifest = preparePackage(root, revision);
  assert.equal(manifest.revision, revision);
  assert.equal(manifest.files.length, Object.keys(files).length);
  for (const file of manifest.files) {
    assert.equal(file.sha256, sha256(Buffer.from(files[file.path])));
    assert.equal(file.bytes, Buffer.byteLength(files[file.path]));
  }
  const names = readFileSync(join(root, 'deployment-files.nul'), 'utf8').split('\0');
  assert.deepEqual(names, [...manifest.files.map(file => file.path), 'deployment-manifest.json', 'SHA256SUMS', '']);
  const sums = readFileSync(join(root, 'SHA256SUMS'), 'utf8');
  assert.ok(sums.includes(sha256(readFileSync(join(root, 'deployment-manifest.json'))) + '  deployment-manifest.json\n'));
  assert.ok(!sums.includes('deploy/not-an-application.sh'));
});

test('rejects a stale frontend revision before creating deployment metadata', t => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'fe/deploy-revision.txt'), 'b'.repeat(40) + '\n');
  assert.throws(() => preparePackage(root, revision), /Frontend revision differs/);
  assert.throws(() => readFileSync(join(root, 'deployment-manifest.json')), { code: 'ENOENT' });
});

test('rejects duplicate release identities', t => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'be/AppReleases/releases.json'), '[{"releaseId":"x","version":"1.0.0"},{"releaseId":"x","version":"1.0.1"}]');
  assert.throws(() => preparePackage(root, revision), /Duplicate release identity/);
});

for (const [name, row, expected] of [
  ['missing identity', { version: '1.14.10' }, /Missing release identity/],
  ['blank identity', { releaseId: ' ', version: '1.14.10' }, /Missing release identity/],
  ['trimmed duplicate identity', { releaseId: ' x ', version: '1.14.10' }, /Duplicate release identity/],
  ['missing version', { releaseId: 'y' }, /Missing release version/],
  ['non-string version', { releaseId: 'y', version: 10 }, /Missing release version/],
  ['duplicate version', { releaseId: 'y', version: ' 1.14.9 ' }, /Duplicate release version/],
  ['invalid version', { releaseId: 'y', version: '1.14.1e1' }, /Invalid release version/],
  ['version overflow', { releaseId: 'y', version: '1.14.2147483648' }, /Invalid release version/],
  ['patch gap', { releaseId: 'y', version: '1.14.11' }, /must be continuous/],
  ['minor without patch reset', { releaseId: 'y', version: '1.15.1' }, /must be continuous/],
  ['major without minor reset', { releaseId: 'y', version: '2.1.0' }, /must be continuous/],
]) test('REL-02 rejects ' + name + ' before preparing metadata', t => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'be/AppReleases/releases.json'), JSON.stringify([{ releaseId: 'x', version: '1.14.9' }, row]));
  assert.throws(() => preparePackage(root, revision), expected);
  for (const file of ['deployment-manifest.json', 'SHA256SUMS', 'deployment-files.nul']) {
    assert.throws(() => readFileSync(join(root, file)), { code: 'ENOENT' });
  }
});

test('REL-02 checks numeric version succession without rewriting catalog order or case-sensitive identities', t => {
  const { root } = fixture(t);
  const catalog = JSON.stringify([
    { releaseId: 'X', version: ' 1.14.1000 ' },
    { releaseId: 'x', version: '1.14.999' },
    { releaseId: 'major', version: '2.0.0' },
    { ReleaseId: 'minor', Version: '1.15.0' },
  ]);
  writeFileSync(join(root, 'be/AppReleases/releases.json'), catalog);
  const { files } = preparePackage(root, revision);
  assert.equal(files.find(file => file.path === 'be/AppReleases/releases.json').sha256, sha256(Buffer.from(catalog)));
});

test('rejects unexpected links without following a junction into another directory', t => {
  const { root } = fixture(t);
  symlinkSync(join(root, 'be'), join(root, 'fe/assets/link'), 'junction');
  assert.throws(() => preparePackage(root, revision), /Package links/);
});

test('rejects Windows control/device names and repeated preparation', t => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'fe/assets/con.txt'), 'not portable');
  assert.throws(() => preparePackage(root, revision), /device path/);
  rmSync(join(root, 'fe/assets/con.txt'));
  preparePackage(root, revision);
  assert.throws(() => preparePackage(root, revision), /metadata already exists/);
});
