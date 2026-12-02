import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readSync, renameSync, rmSync, statfsSync, writeFileSync,
} from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { safeRelativePath, windowsAdapter } from './xsenus-artifact-store.mjs';
import { validatePrivateRecovery } from './windows-vps-deploy.mjs';

const manifestSuffix = '.manifest.json';
const receiptName = 's3-verification.json';
const manifestLimit = 2 * 1024 ** 2;
const hour = 60 * 60 * 1000;
const destination = 'D:/PayPlannerOffsiteBackups';
const awsExecutable = 'C:/Program Files/Amazon/AWSCLIV2/aws.exe';
const profile = 'payplanner-backup-read';

class BackupExportError extends Error {}

function requireCondition(condition, message) {
  if (!condition) throw new BackupExportError(message);
}

function checkedPath(value) {
  try {
    return safeRelativePath(value);
  } catch {
    throw new BackupExportError('Backup contains an unsafe relative path.');
  }
}

function checkedDigest(value) {
  requireCondition(typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value), 'Backup record contains an invalid SHA-256.');
  return value.toLowerCase();
}

function checkedSize(value) {
  requireCondition(Number.isSafeInteger(value) && value > 0, 'Backup record contains an invalid size.');
  return value;
}

function parseJson(bytes) {
  try {
    return JSON.parse(bytes);
  } catch {
    throw new BackupExportError('Backup export received invalid JSON.');
  }
}

function parsedTime(value) {
  requireCondition(typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value), 'Backup record lacks a UTC-compatible timestamp.');
  const time = Date.parse(value);
  requireCondition(Number.isFinite(time), 'Backup record contains an invalid timestamp.');
  return time;
}

function parseManifest(bytes, key) {
  const manifest = parseJson(bytes.toString('utf8'));
  requireCondition(manifest?.status === 'complete' && [1, 2, 3, 4, 5].includes(manifest.formatVersion)
    && /^[a-f0-9-]{32,36}$/i.test(manifest.backupId ?? ''), 'Unsupported or incomplete backup manifest.');
  const relativePath = checkedPath(manifest.backupRelativePath);
  const fileName = posix.basename(relativePath);
  requireCondition(fileName === manifest.backupFileName && posix.basename(key) === fileName + manifestSuffix,
    'S3 manifest name differs from the backup file name.');
  const archiveKey = key.slice(0, -manifestSuffix.length);
  const primary = { path: relativePath, key: archiveKey, bytes: checkedSize(manifest.sizeBytes), sha256: checkedDigest(manifest.sha256) };
  const parts = manifest.parts ?? [];
  requireCondition(Array.isArray(parts) && parts.length <= 64, 'Backup has an invalid part inventory.');
  const database = parts.filter(part => part?.kind === 'database');
  requireCondition(database.length <= 1 && (manifest.formatVersion < 3 || database.length === 1),
    'The database part is missing or duplicated.');
  if (database.length) {
    const part = database[0];
    requireCondition(part.relativePath === primary.path && part.sizeBytes === primary.bytes
      && checkedDigest(part.sha256) === primary.sha256, 'Database entry differs from the manifest.');
  }
  const optional = parts.filter(part => part?.kind !== 'database').map(part => {
    requireCondition(part && typeof part.kind === 'string' && part.kind.length > 0, 'Invalid backup part.');
    const path = checkedPath(part.relativePath);
    return { path, key: archiveKey + '.' + posix.basename(path), bytes: checkedSize(part.sizeBytes), sha256: checkedDigest(part.sha256) };
  });
  const files = [primary, ...optional];
  const paths = [relativePath + manifestSuffix, receiptName, ...files.map(file => file.path)].map(path => path.toLowerCase());
  requireCondition(new Set(paths).size === paths.length && new Set(files.map(file => file.key)).size === files.length,
    'Backup files or S3 objects have colliding names.');
  requireCondition(!paths.some(path => paths.some(other => other !== path && other.startsWith(path + '/'))),
    'Backup inventory mixes a file and a directory.');
  return { files, relativePath, createdAt: parsedTime(manifest.createdAtUtc), id: manifest.backupId };
}

function localFile(root, path) {
  return join(root, ...path.split('/'));
}

function ordinaryFile(path) {
  const details = lstatSync(path);
  requireCondition(details.isFile() && !details.isSymbolicLink() && details.nlink === 1, 'Unexpected local backup file type.');
  return details;
}

function verifyFile(file, expected) {
  const before = ordinaryFile(file);
  requireCondition(before.size === expected.bytes, 'A downloaded backup part has an unexpected size.');
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (let count; (count = readSync(fd, buffer)) > 0;) hash.update(buffer.subarray(0, count));
  } finally {
    closeSync(fd);
  }
  const after = ordinaryFile(file);
  requireCondition(after.size === before.size && after.mtimeMs === before.mtimeMs && after.ino === before.ino
    && hash.digest('hex') === expected.sha256, 'A downloaded backup part failed SHA-256 verification.');
}

export function exportBackup({ root, prefix, maxAgeHours, s3, now = Date.now() }) {
  checkedPath(prefix);
  requireCondition(Number.isInteger(maxAgeHours) && maxAgeHours >= 1 && maxAgeHours <= 72, 'Backup freshness must be between 1 and 72 hours.');
  const searchPrefix = prefix + '/';
  const listing = s3.list(searchPrefix);
  requireCondition(Array.isArray(listing) && listing.length <= 10000, 'S3 backup listing exceeds its supported scope.');
  const objects = new Map(listing.filter(item => typeof item?.Key === 'string' && item.Key.startsWith(searchPrefix))
    .map(item => [item.Key, item]));
  const threshold = now - maxAgeHours * hour;
  const candidates = [...objects.values()].filter(item => item.Key.endsWith(manifestSuffix)
    && parsedTime(item.LastModified) >= threshold);
  requireCondition(candidates.length > 0 && candidates.length <= 128, 'No recent completed backup manifest was found, or there are too many candidates.');
  const stage = mkdtempSync(join(root, 's3-pending-'));
  let published = false;
  try {
    const recent = [];
    for (const [index, object] of candidates.entries()) {
      requireCondition(checkedSize(object.Size) <= manifestLimit, 'S3 backup manifest is too large.');
      const file = join(stage, 'candidate-' + index);
      s3.download(object, file);
      requireCondition(ordinaryFile(file).size === object.Size, 'S3 manifest size differs from its listing.');
      const bytes = readFileSync(file);
      rmSync(file);
      const manifest = parseManifest(bytes, object.Key);
      requireCondition(manifest.createdAt <= now + 5 * 60 * 1000, 'A backup manifest has a future creation time.');
      if (manifest.createdAt >= threshold) recent.push({ ...manifest, bytes, object });
    }
    requireCondition(recent.length > 0, 'The S3 manifests belong to backups older than the allowed freshness window.');
    recent.sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id));
    const selected = recent[0];
    const manifestSha256 = createHash('sha256').update(selected.bytes).digest('hex');
    const final = join(root, 's3-backup-' + manifestSha256);
    const expectedManifest = { bytes: selected.bytes.length, sha256: manifestSha256 };
    const manifestPath = localFile(stage, selected.relativePath + manifestSuffix);
    let totalBytes = selected.bytes.length;
    for (const file of selected.files) {
      requireCondition(objects.get(file.key)?.Size === file.bytes, 'The newest S3 backup is missing a part or its size differs.');
      totalBytes += file.bytes;
    }
    const disk = statfsSync(root, { bigint: true });
    requireCondition(Number.isSafeInteger(totalBytes) && disk.bavail * disk.bsize >= BigInt(totalBytes) + 1024n ** 3n,
      'Insufficient space for a complete copy and disk reserve.');

    for (const file of selected.files) {
      const destination = localFile(stage, file.path);
      mkdirSync(dirname(destination), { recursive: true });
      s3.download(objects.get(file.key), destination);
      verifyFile(destination, file);
    }
    s3.download(selected.object, manifestPath);
    verifyFile(manifestPath, expectedManifest);
    const receipt = { schemaVersion: 1, source: 's3', backupId: selected.id, createdAtUtc: new Date(selected.createdAt).toISOString(),
      verifiedAtUtc: new Date(now).toISOString(), verifiedParts: selected.files.length, bytes: totalBytes, manifestSha256 };
    writeFileSync(join(stage, receiptName), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', flush: true });

    if (existsSync(final)) {
      const directory = lstatSync(final);
      requireCondition(directory.isDirectory() && !directory.isSymbolicLink(), 'Unexpected published backup directory.');
      // Published copies are immutable. A verified repeat may reuse the directory.
      for (const file of selected.files) verifyFile(localFile(final, file.path), file);
      verifyFile(localFile(final, selected.relativePath + manifestSuffix), expectedManifest);
      const receiptFile = join(final, receiptName);
      requireCondition(ordinaryFile(receiptFile).size <= manifestLimit, 'Unexpected local verification receipt.');
      const previous = parseJson(readFileSync(receiptFile, 'utf8'));
      requireCondition(previous?.schemaVersion === 1 && previous.source === 's3' && previous.manifestSha256 === manifestSha256
        && previous.verifiedParts === receipt.verifiedParts && previous.bytes === receipt.bytes, 'The published backup receipt differs.');
      return { ...receipt, reused: true };
    }
    renameSync(stage, final);
    published = true;
    return { ...receipt, reused: false };
  } finally {
    if (!published) {
      requireCondition(dirname(stage) === resolve(root) && posix.basename(stage.replaceAll('\\', '/')).startsWith('s3-pending-'),
        'Staging directory escaped the backup root.');
      requireCondition(!lstatSync(stage).isSymbolicLink(), 'Staging directory became a link.');
      rmSync(stage, { recursive: true, force: true });
    }
  }
}

function checkedSettings(settings) {
  requireCondition(settings && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(settings.bucket ?? '')
    && /^[a-z0-9-]{2,40}$/.test(settings.region ?? ''), 'Local S3 settings must identify an explicit bucket and region.');
  if (settings.endpoint !== undefined) {
    let url;
    try { url = new URL(settings.endpoint); } catch { throw new BackupExportError('The local S3 endpoint is invalid.'); }
    requireCondition(url.protocol === 'https:' && url.origin === settings.endpoint,
      'The local S3 endpoint must be an HTTPS origin.');
  }
  return settings;
}

function awsReader(settings) {
  requireCondition(existsSync(awsExecutable), 'AWS CLI v2 is missing from the approved Windows host.');
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^AWS_/i.test(name)));
  Object.assign(environment, { AWS_EC2_METADATA_DISABLED: 'true', AWS_PAGER: '', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true' });
  const common = ['--profile', profile, '--region', settings.region, '--no-cli-pager', '--output', 'json', '--cli-connect-timeout', '15'];
  if (settings.endpoint) common.push('--endpoint-url', settings.endpoint);
  function run(command, args) {
    const result = spawnSync(awsExecutable, [...common, 's3api', command, '--bucket', settings.bucket, ...args],
      { env: environment, encoding: 'utf8', windowsHide: true, timeout: 20 * 60 * 1000, maxBuffer: 16 * 1024 ** 2 });
    requireCondition(result.status === 0, 'S3 ' + command + ' failed. Verify the read-only profile and storage availability.');
    return parseJson(result.stdout);
  }
  return {
    list(prefix) {
      const reply = run('list-objects-v2', ['--prefix', prefix, '--max-items', '10000']);
      requireCondition(!reply.NextToken, 'S3 listing did not cover the selected backup prefix.');
      return reply.Contents ?? [];
    },
    download(object, path) {
      const args = ['--key', object.Key, '--range', 'bytes=0-' + object.Size];
      if (typeof object.ETag === 'string' && /^"[a-f0-9-]+"$/i.test(object.ETag)) args.push('--if-match', object.ETag);
      const result = run('get-object', [...args, path]);
      requireCondition(result.ContentLength === object.Size, 'The S3 response differs from the listed object size.');
    },
  };
}

function main() {
  const env = process.env;
  const tag = /^refs\/tags\/payplanner-s3-export-[0-9]{8}[-a-z0-9]*$/.test(env.GITHUB_REF ?? '');
  requireCondition(process.platform === 'win32' && env.COMPUTERNAME?.toUpperCase() === 'XSENUS'
    && env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === 'Xsenus/PayPlanner'
    && env.RUNNER_NAME === 'PayPlanner-S3-Backup' && env.GITHUB_ACTOR === 'Xsenus'
    && (tag && env.GITHUB_EVENT_NAME === 'push' || env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_EVENT_NAME === 'workflow_dispatch')
    && env.GITHUB_WORKFLOW_REF === 'Xsenus/PayPlanner/.github/workflows/s3-backup-export.yml@' + env.GITHUB_REF,
  'Backup export requires the separately approved Windows runner and workflow ref.');

  const root = resolve(destination);
  const settingsPath = join(root, 's3-export-settings.json');
  const paths = [dirname(root), root, settingsPath];
  const inspection = windowsAdapter().inspect(paths);
  validatePrivateRecovery(inspection, paths, root);
  const settings = checkedSettings(parseJson(readFileSync(settingsPath, 'utf8')));
  const receipt = exportBackup({ root, prefix: settings.prefix ?? 'backups/database',
    maxAgeHours: settings.maxAgeHours ?? 24, s3: awsReader(settings) });
  console.log('S3 backup verified on the private Windows disk. Parts: ' + receipt.verifiedParts + '.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof BackupExportError ? error.message : 'Backup export failed before a verified copy could be published.');
    process.exitCode = 1;
  }
}
