import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const batchPattern = /^(fast|heavy|exclusive)-[0-9]+$/;
const eventKinds = new Set(['initial-budget', 'lane-budget', 'launch-budget', 'budget-change', 'memory-floor', 'admission-wait', 'admission-ready', 'admission-timeout', 'started', 'native-exit']);
const errorKinds = new Set(['InvalidDataException', 'IOException', 'Win32Exception', 'InvalidOperationException',
  'UnauthorizedAccessException', 'OutOfMemoryException', 'TaskCanceledException', 'OperationCanceledException', 'JsonException']);
const numberFields = ['BatchCount', 'AdmittedWorkers', 'AvailableBytes', 'Processors', 'Workers', 'Active', 'Cases', 'ExitCode', 'VstestPeakWorkingSetBytes'];
const uploadFailureStages = new Set(['separate-version-response', 'separate-writ-response',
  'separate-document-response', 'separate-document-version-response']);
const retirementPhases = new Set(['class-dependency-admission', 'source-key-cold', 'production-build',
  'asset-publish-hash', 'source-key-after-build', 'source-key-hit', 'asset-before-case',
  'preview-listen', 'browser-open', 'browser-goto', 'browser-snapshot', 'scenario',
  'source-key-after-case', 'asset-after-case', 'browser-close', 'preview-close',
  'class-dependency-finalization', 'class-source-finalization', 'class-asset-finalization']);
const retirementFailureCodes = [
  ['Input or artifact must be an ordinary file', 'non-ordinary-file'],
  ['Input or artifact root must be an ordinary directory', 'non-ordinary-directory'],
  ['Unowned input link', 'unowned-input-link'],
  ['Non-ordinary root configuration', 'non-ordinary-root-configuration'],
  ['Dependency/tool drift invalidates the entire class', 'dependency-tool-drift'],
  ['Production artifact was replaced, extended or truncated', 'asset-drift'],
  ['A required entry or notification chunk is missing', 'required-asset-missing'],
  ['Inputs changed during production build', 'build-input-drift'],
  ['Source/config/environment changed between cases', 'case-input-drift'],
  ['Partial build cannot be retried', 'partial-build'],
  ['Faulted class owner cannot build or qualify another case', 'faulted-node-owner'],
  ['Invalid bundle root.', 'invalid-bundle-root'],
  ['Bundle ownership changed.', 'bundle-owner-changed'],
  ['Bundle ownership cannot follow a reparse point.', 'bundle-reparse-point'],
  ['The class-owned API address is busy or unproven.', 'bundle-address-unproven'],
  ['A failed or interrupted class build cannot admit another runtime.', 'failed-build-admission'],
  ['Bundle address was not safely returned.', 'bundle-address-not-returned'],
  ['A bundle child has not released its lease.', 'bundle-lease-not-released'],
  ['Failed build owner is preserved for inspection:', 'failed-build-preserved'],
  ['Class bundle inputs changed or could not be verified.', 'class-finalization-failed'],
  ['Project root is missing.', 'project-root-missing'],
  ['Synthetic writable backend failed before listening:', 'backend-startup-failed'],
  ['Owned restarted backend exited before listening', 'backend-restart-failed'],
  ['Browser fixture could not start.', 'browser-process-not-started'],
  ['AssertionError [ERR_ASSERTION]', 'node-assertion-failed'],
  ["code: 'MODULE_NOT_FOUND'", 'node-module-not-found'],
  ["code: 'ERR_MODULE_NOT_FOUND'", 'node-module-not-found'],
  ["code: 'ERR_DLOPEN_FAILED'", 'node-native-module-load-failed'],
  ['The browser never reached the owned boundary.', 'browser-boundary-not-reached'],
  ['Unavailable proof released the identity', 'unavailable-proof-identity-released'],
  ['Unavailable proof lost unsaved fields', 'unavailable-proof-draft-lost'],
  ['Ordinary polling released a retired identity', 'polling-released-identity'],
  ['The forced outage did not exercise explicit unresolved-proof recovery', 'outage-recovery-not-exercised'],
  ['A refused proof was silently accepted', 'refused-proof-accepted'],
  ['Confirmed retirement retained its browser identity', 'confirmed-identity-retained'],
  ['Checkpoint writer readiness timed out.', 'storage-checkpoint-readiness-timeout'],
  ['Owned checkpoint writer did not start.', 'storage-checkpoint-not-started'],
];
const retirementExceptionKinds = ['System.IO.IOException', 'System.IO.FileNotFoundException',
  'System.IO.DirectoryNotFoundException', 'System.UnauthorizedAccessException', 'System.TimeoutException',
  'System.OperationCanceledException', 'System.Threading.Tasks.TaskCanceledException',
  'System.OutOfMemoryException', 'System.ComponentModel.Win32Exception', 'System.Net.Sockets.SocketException',
  'Microsoft.Data.Sqlite.SqliteException', 'Npgsql.NpgsqlException', 'Npgsql.PostgresException',
  'Xunit.Sdk.TrueException', 'Xunit.Sdk.EqualException'];

function durationMilliseconds(attributes) {
  const value = /\bduration="(\d{2}):([0-5]\d):([0-5]\d)(?:\.(\d{1,7}))?"/.exec(attributes);
  if (!value) return null;
  const milliseconds = Math.round((Number(value[1]) * 3600 + Number(value[2]) * 60
    + Number(value[3]) + Number('0.' + (value[4] ?? '0'))) * 1000);
  return milliseconds <= 86_400_000 ? milliseconds : null;
}

function retirementDiagnostics(text) {
  // Observed signals only, not a root-cause verdict or a qualification gate.
  // Never reflect exception messages, paths, names, payloads or arbitrary JSON.
  const phases = new Map();
  const marker = 'CASE_RETIREMENT_BUNDLE_PHASE ';
  let offset = -marker.length;
  let scanned = 0;
  for (; scanned < 256; scanned++) {
    offset = text.indexOf(marker, offset + marker.length);
    if (offset < 0) break;
    const prefix = text.slice(offset + marker.length, offset + marker.length + 1024).replaceAll('&quot;', '"');
    try {
      const value = JSON.parse(prefix.slice(0, prefix.indexOf('}') + 1));
      if (!retirementPhases.has(value.phase) || typeof value.completed !== 'boolean'
        || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0 || value.elapsedMs > 3_600_000) continue;
      // TRX can repeat a marker in ErrorInfo and stdout. These are marker
      // occurrences, never a count of distinct cases or canonical outcomes.
      const row = phases.get(value.phase) ?? { phase: value.phase, completedMarkers: 0, failedMarkers: 0, maximumElapsedMs: 0 };
      row[value.completed ? 'completedMarkers' : 'failedMarkers']++;
      row.maximumElapsedMs = Math.max(row.maximumElapsedMs, Math.ceil(value.elapsedMs));
      phases.set(value.phase, row);
    } catch { /* Malformed diagnostic text never becomes public output or success evidence. */ }
  }
  return {
    observedFailureCodes: [...new Set(retirementFailureCodes.filter(([message]) => text.includes(message)).map(([, code]) => code))].sort(),
    observedExceptionKinds: retirementExceptionKinds.filter(kind => text.includes(kind)),
    phases: [...phases.values()].sort((a, b) => a.phase < b.phase ? -1 : a.phase > b.phase ? 1 : 0),
    phaseMarkersScanned: scanned,
    phaseMarkersTruncated: scanned === 256 && text.indexOf(marker, offset + marker.length) >= 0,
  };
}

function readJson(path) {
  try {
    const info = lstatSync(path);
    assert.ok(info.isFile() && !info.isSymbolicLink() && info.size <= 8 * 1024 * 1024);
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('Execution metadata is unreadable or unsafe');
  }
}

function directory(path) {
  const info = lstatSync(path);
  assert.ok(info.isDirectory() && !info.isSymbolicLink(), 'Execution directory must be ordinary');
}

// TRX may repeat captured output on failures. These are observations only,
// never a substitute for the native result or the scheduler's wall clock.
function observedTemplateSetup(text) {
  const summary = { pgModel: 0, pgMigrated: 0, sqlite: 0, totalMs: 0 };
  const markers = /Owned (bank-model|PostgreSQL|SQLite migrated) template: [^\r\n<]{0,180}?; prepareMs=(\d{1,8})\b/g;
  for (const match of text.matchAll(markers)) {
    if (match[1] === 'bank-model') summary.pgModel++;
    else if (match[1] === 'PostgreSQL') summary.pgMigrated++;
    else summary.sqlite++;
    summary.totalMs += Number(match[2]);
  }
  return summary;
}

function batchElapsedMs(run) {
  const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/;
  const times = [run?.StartedUtc, run?.FinishedUtc];
  if (!times.every(value => typeof value === 'string' && utc.test(value))) return null;
  const elapsed = Date.parse(times[1]) - Date.parse(times[0]);
  return elapsed >= 0 && elapsed <= 86_400_000 ? elapsed : null;
}

function trxSummary(path) {
  let text;
  try {
    const info = lstatSync(path);
    assert.ok(info.isFile() && !info.isSymbolicLink() && info.size <= 64 * 1024 * 1024);
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { available: false };
    throw new Error('Test result metadata is unreadable or unsafe');
  }
  const counts = {}, unsuccessfulIds = [], unsuccessfulCaseDetails = [];
  // Diagnostic extraction only; the existing native verifier still qualifies
  // the complete XML and exact case union. Never reflect names or error text.
  for (const match of text.matchAll(/<UnitTestResult\b([^>]{0,65536})>/g)) {
    const outcome = /\boutcome="([A-Za-z]+)"/.exec(match[1])?.[1];
    const id = /\btestId="([a-fA-F0-9-]{36})"/.exec(match[1])?.[1];
    if (!['Passed', 'Failed', 'NotExecuted', 'Timeout', 'Aborted', 'Inconclusive', 'Error', 'NotRunnable', 'Warning', 'Pending'].includes(outcome)) continue;
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    if (outcome !== 'Passed' && id) {
      unsuccessfulIds.push(id);
      if (unsuccessfulCaseDetails.length < 100) {
        const start = match.index + match[0].length;
        const end = text.indexOf('</UnitTestResult>', start);
        const nextResult = text.indexOf('<UnitTestResult', start);
        const selfClosing = match[0].endsWith('/>');
        const boundedBodyAvailable = selfClosing || (end >= start && end - start <= 65_536
          && (nextResult < 0 || nextResult > end));
        const body = boundedBodyAvailable && !selfClosing ? text.slice(start, end) : '';
        // Captured entries can repeat a case for fixture cleanup. They never
        // replace the native verifier's exact case union or qualification.
        unsuccessfulCaseDetails.push({ id, outcome, durationMs: durationMilliseconds(match[1]), boundedBodyAvailable,
          observedExceptionKinds: retirementExceptionKinds.filter(kind => body.includes(kind)),
          observedFailureCodes: [...new Set(retirementFailureCodes.filter(([message]) => body.includes(message))
            .map(([, code]) => code))].sort() });
      }
    }
  }
  const browserFailureStages = new Set();
  if (text.includes('CASE_RETIREMENT_BUNDLE_TEMP_ROOT_MISMATCH')) browserFailureStages.add('temporary-root-mismatch');
  const marker = 'CASE_RETIREMENT_UPLOAD_WAIT ';
  let offset = -marker.length;
  // Emit only fixed stage codes, never the diagnostic object, paths or errors.
  for (let captured = 0; captured < 100; captured++) {
    offset = text.indexOf(marker, offset + marker.length);
    if (offset < 0) break;
    const prefix = text.slice(offset + marker.length, offset + marker.length + 200).replaceAll('&quot;', '"');
    const stage = /^\{"phase":"([^"\r\n]{1,64})"/.exec(prefix)?.[1];
    if (uploadFailureStages.has(stage)) browserFailureStages.add(stage);
  }
  return { available: true, capturedOutcomes: counts, unsuccessfulIds: unsuccessfulIds.slice(0, 100), unsuccessfulCaseDetails,
    browserFailureStages: [...browserFailureStages].sort(),
    retirementDiagnostics: retirementDiagnostics(text), observedTemplateSetup: observedTemplateSetup(text),
    omittedIds: Math.max(0, unsuccessfulIds.length - 100) };
}

// Report only typed scheduler metadata. Never print test stdout/stderr, exception
// messages, configuration, environment variables, or arbitrary JSON properties.
export function executionReport(resultsRoot, shard) {
  assert.ok(Number.isInteger(shard) && shard >= 0 && shard <= 15, 'Invalid shard');
  const root = join(resultsRoot, `shard-${shard}`);
  try {
    directory(resultsRoot);
    directory(root);
  } catch (error) {
    if (error.code === 'ENOENT') return { shard, available: false };
    throw error;
  }
  const execution = readJson(join(root, 'execution.json'));
  const events = (Array.isArray(execution?.Events) ? execution.Events : []).flatMap(event => {
    if (!eventKinds.has(event?.Kind)) return [];
    const row = { Kind: event.Kind };
    if (batchPattern.test(event.Id ?? '')) row.Id = event.Id;
    if (['fast', 'heavy', 'exclusive'].includes(event.Lane)) row.Lane = event.Lane;
    for (const field of numberFields) if (Number.isSafeInteger(event[field])) row[field] = event[field];
    return [row];
  });
  const batches = [];
  const batchRoot = join(root, 'batches');
  try {
    directory(batchRoot);
    for (const name of readdirSync(batchRoot).sort()) {
      assert.match(name, batchPattern);
      directory(join(batchRoot, name));
      const run = readJson(join(batchRoot, name, 'run.json'));
      batches.push({ batch: name, metadataPresent: run !== null, elapsedMs: batchElapsedMs(run),
        exitCode: Number.isSafeInteger(run?.ExitCode) ? run.ExitCode : null,
        errorKind: errorKinds.has(run?.ErrorKind) ? run.ErrorKind : run?.ErrorKind ? 'other' : null,
        results: trxSummary(join(batchRoot, name, 'results.trx')),
        qualified: readJson(join(batchRoot, name, 'qualification.json'))?.Qualified === true });
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return { shard, available: true, events, batches };
}

export function failureAnnotations(report) {
  const prefix = `::warning title=Backend shard ${report.shard} diagnostics::`;
  if (!report.available) return [prefix + 'No shard results were recorded.'];
  const failures = report.batches.filter(batch => !batch.qualified);
  if (failures.length === 0) {
    return [prefix + `No unqualified batch recorded (batches=${report.batches.length}).`];
  }
  const batchLimit = 8;
  const testLimit = 6;
  const annotations = [
    prefix + `Unqualified batches=${failures.length}; omitted batches=${Math.max(0, failures.length - batchLimit)}.`,
  ];
  for (const batch of failures.slice(0, batchLimit)) {
    const { results } = batch;
    const tests = results.unsuccessfulCaseDetails ?? [];
    const details = tests.slice(0, testLimit).map(test => ({
      id: test.id,
      outcome: test.outcome,
      ms: test.durationMs,
      kinds: test.observedExceptionKinds.slice(0, 3),
      codes: test.observedFailureCodes.slice(0, 3),
    }));
    annotations.push(prefix + JSON.stringify({
      batch: batch.batch,
      metadata: batch.metadataPresent,
      exit: batch.exitCode,
      error: batch.errorKind,
      outcomes: results.capturedOutcomes ?? null,
      browserStages: results.browserFailureStages ?? [],
      tests: details,
      omittedTests: (results.omittedIds ?? 0) + tests.length - details.length,
    }));
  }
  return annotations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const shard = process.argv[2] ?? '';
  const annotate = process.env.PAYPLANNER_SHARD_OUTCOME === 'failure';
  const validShard = /^(?:[0-9]|1[0-5])$/.test(shard);
  try {
    assert.ok(validShard);
    assert.equal(process.argv.length, 3);
    const report = executionReport(resolve('test-results'), Number(shard));
    console.log(JSON.stringify(report));
    if (annotate) for (const line of failureAnnotations(report)) console.log(line);
  } catch {
    console.error('Backend execution report unavailable; retained artifacts remain authoritative');
    if (annotate && validShard) {
      console.log(`::warning title=Backend shard ${shard} diagnostics::Execution metadata unavailable.`);
    }
    process.exitCode = 1;
  }
}
