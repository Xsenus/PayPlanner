import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportBackup } from './s3-backup-export.mjs';

const prefix = 'backups/database';
const now = Date.parse('2026-12-02T12:00:00Z');
const sha = input => createHash('sha256').update(input).digest('hex');

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'payplanner-s3-export-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contents = new Map();
  const calls = [];
  const s3 = {
    list(query) {
      assert.equal(query, prefix + '/');
      return [...contents].map(([Key, object]) => ({
        Key, Size: object.bytes.length, LastModified: object.lastModified ?? '2026-12-02T11:45:00Z',
      }));
    },
    download(object, path) {
      calls.push(object.Key);
      const stored = contents.get(object.Key);
      assert.ok(stored);
      writeFileSync(path, stored.bytes, { flag: 'wx' });
    },
  };
  return { root, contents, calls, s3, run: () => exportBackup({ root, prefix, maxAgeHours: 24, s3, now }) };
}

function addBackup(contents, tag = 'latest', changeManifest = manifest => manifest) {
  const file = 'payplanner_' + tag + '.backup';
  const path = '2026/12/' + file;
  const key = prefix + '/2026/12/' + file;
  const database = Buffer.from('synthetic PostgreSQL dump ' + tag);
  const files = Buffer.from('synthetic enclosed file data ' + tag);
  const manifest = {
    formatVersion: 4, backupId: tag === 'latest' ? 'a'.repeat(32) : 'b'.repeat(32),
    status: 'complete', backupFileName: file, backupRelativePath: path, createdAtUtc: '2026-12-02T11:30:00Z',
    sizeBytes: database.length, sha256: sha(database),
    parts: [
      { kind: 'database', relativePath: path, sizeBytes: database.length, sha256: sha(database), required: true },
      { kind: 'files', relativePath: path + '.fileset', sizeBytes: files.length, sha256: sha(files), required: true },
    ],
  };
  const manifestKey = key + '.manifest.json';
  contents.set(manifestKey, { bytes: Buffer.from(JSON.stringify(changeManifest(manifest))) });
  contents.set(key, { bytes: database });
  const partKey = key + '.' + file + '.fileset';
  contents.set(partKey, { bytes: files });
  return { manifestKey, key, partKey, file, database, files };
}

test('downloads and verifies the full S3 set and keeps the relative layout', t => {
  const state = setup(t);
  const backup = addBackup(state.contents);
  const result = state.run();
  assert.equal(result.verifiedParts, 2);
  const [published] = readdirSync(state.root);
  assert.match(published, /^s3-backup-[a-f0-9]{64}$/);
  assert.deepEqual(readFileSync(join(state.root, published, '2026', '12', backup.file)), backup.database);
  assert.deepEqual(readFileSync(join(state.root, published, '2026', '12', backup.file + '.fileset')), backup.files);
  assert.equal(JSON.parse(readFileSync(join(state.root, published, 's3-verification.json'), 'utf8')).source, 's3');
  assert.equal(state.calls.filter(key => key === backup.manifestKey).length, 2);
});

test('selects by backup creation time when an older S3 upload was retried later', t => {
  const state = setup(t);
  const latest = addBackup(state.contents);
  const older = addBackup(state.contents, 'older', manifest => ({ ...manifest, createdAtUtc: '2026-12-02T10:00:00Z' }));
  state.contents.get(older.manifestKey).lastModified = '2026-12-02T11:55:00Z';
  assert.equal(state.run().backupId, 'a'.repeat(32));
  assert.ok(state.calls.includes(latest.key));
  assert.ok(!state.calls.includes(older.key));
});

test('an incomplete latest copy does not fall back to an older backup', t => {
  const state = setup(t);
  const latest = addBackup(state.contents);
  addBackup(state.contents, 'older', manifest => ({ ...manifest, createdAtUtc: '2026-12-02T10:00:00Z' }));
  state.contents.delete(latest.partKey);
  assert.throws(state.run, /newest S3 backup is missing/);
  assert.deepEqual(readdirSync(state.root), []);
});

test('rejects a matching-size object with damaged data and keeps an earlier verified copy', t => {
  const state = setup(t);
  const backup = addBackup(state.contents);
  state.run();
  const published = readdirSync(state.root);
  const part = state.contents.get(backup.partKey);
  part.bytes = Buffer.from(part.bytes);
  part.bytes[0] ^= 1;
  assert.throws(state.run, /failed SHA-256/);
  assert.deepEqual(readdirSync(state.root), published);
});

test('a verified repeat reuses the immutable output and rechecks S3', t => {
  const state = setup(t);
  const backup = addBackup(state.contents);
  assert.equal(state.run().reused, false);
  state.calls.length = 0;
  assert.equal(state.run().reused, true);
  assert.ok(state.calls.includes(backup.partKey));
  assert.equal(readdirSync(state.root).length, 1);
});

test('rejects a recently uploaded but stale backup', t => {
  const state = setup(t);
  addBackup(state.contents, 'older', manifest => ({ ...manifest, createdAtUtc: '2026-11-30T10:00:00Z' }));
  assert.throws(state.run, /older than the allowed freshness window/);
  assert.deepEqual(readdirSync(state.root), []);
});

test('refuses a path traversal in a manifest', t => {
  const state = setup(t);
  addBackup(state.contents, 'latest', manifest => {
    manifest.parts[1].relativePath = '../../outside.fileset';
    return manifest;
  });
  assert.throws(state.run, /unsafe relative path/);
  assert.deepEqual(readdirSync(state.root), []);
});

test('refuses conflicting remote part names before writing a backup', t => {
  const state = setup(t);
  addBackup(state.contents, 'latest', manifest => {
    manifest.parts.push({ ...manifest.parts[1], relativePath: 'another/' + manifest.backupFileName + '.fileset' });
    return manifest;
  });
  assert.throws(state.run, /colliding names/);
  assert.deepEqual(readdirSync(state.root), []);
});

test('verifies the S3 manifest again before publishing', t => {
  const state = setup(t);
  const backup = addBackup(state.contents);
  const download = state.s3.download;
  state.s3.download = (object, path) => {
    if (object.Key === backup.manifestKey && state.calls.includes(object.Key)) {
      const stored = state.contents.get(object.Key);
      stored.bytes = Buffer.from(stored.bytes);
      stored.bytes[0] ^= 1;
    }
    download(object, path);
  };
  assert.throws(state.run, /failed SHA-256/);
  assert.deepEqual(readdirSync(state.root), []);
});
