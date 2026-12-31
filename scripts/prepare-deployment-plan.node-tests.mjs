import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { preparePackage, sha256 } from './prepare-deployment-package.mjs';
import { validateManualTransfer, andreyInstalledRevision, audit976InstalledRevision, createPlan, crmFollowUpInstalledRevision, qualifiedContext,
  release1000InstalledRevision, release1001InstalledRevision, release1002InstalledRevision, release1007InstalledRevision, release1008InstalledRevision, release1009InstalledRevision, release1010InstalledRevision, release1011InstalledRevision, release1012InstalledRevision, release1013InstalledRevision, release1014InstalledRevision, invoiceReceiptsMigration,
  reviewedCandidate, reviewedActAnnual, release967InstalledRevision, release968InstalledRevision, release969InstalledRevision,
  release970InstalledRevision, release971InstalledRevision, release972InstalledRevision, release976InstalledRevision,
  release977InstalledRevision, release978InstalledRevision, release979InstalledRevision, release980InstalledRevision,
  release981InstalledRevision, release982InstalledRevision, testSpeedInstalledRevision, release983InstalledRevision, backendSpeedInstalledRevision, deploySpeedInstalledRevision, viteInstalledRevision, release984InstalledRevision, release985InstalledRevision, release986InstalledRevision, release987InstalledRevision, release988InstalledRevision, release989InstalledRevision, release990InstalledRevision, release991InstalledRevision, release992InstalledRevision, release993InstalledRevision, release994InstalledRevision, release995InstalledRevision, release996InstalledRevision, correctionMigrations, securityCenterMigration, validateReviewedBaseline } from './prepare-deployment-plan.mjs';
import { parseWorkflow } from './validate-deploy-workflow.mjs';
import { canonicalBytes, safeRelativePath } from './xsenus-artifact-store.mjs';

const revision = 'a'.repeat(40);
test('manual transfer never activates implicitly or accepts a substituted inventory', () => {
  const profile = 'offsite-manual-20260922-v1';
  const manifestSha256 = 'a'.repeat(64);
  const operator = { historyProfile: profile, historyManifestSha256: manifestSha256, expectedPreviousRevision: release991InstalledRevision,
    stoppedArchive: { directory: 'payplanner-deploy-A1b2C3', sha256: 'fea1a5f836f7aed2f114001b48f4945fe5700ee3a2285d6dac083e13d4fd3872' } };
  const archiveSha256 = 'af4065316e53683467949f0767612594f84811c46fcc6ba0c6e2b9b403a20205';
  const history = { status: 'verified-complete-base-plus-two-deltas-history', qualifiedReleaseSha: revision,
    authorisedCandidate: revision, fullDiskReadbackVerifiedInClosedClient: true, sourceHardlinkRecords: [],
    previousRecoveryReceipt: { sha256: '2702b23997286c896864c652ba61750e1e4821112e06b8dc6ed021e45aaf306c' },
    archiveReferences: [{ sha256: archiveSha256 }, { sha256: 'b'.repeat(64) }, { sha256: 'c'.repeat(64) }],
    manualTransfer: { profile, manifestSha256, originalManifestBase64: Buffer.from('substitute').toString('base64'),
      manualEntriesSha256: '4bd1b543ee0efeebb00660656d0e0b22f4a6a80dbb3d5d414c1b72cab6881654', archiveSha256 } };
  const check = (op, receipt) => validateManualTransfer(op, receipt, revision, release991InstalledRevision);
  assert.equal(check({}, {}), undefined);
  assert.throws(() => check({}, history), /Explicit operator selection required/);
  assert.throws(() => check({ historyProfile: 'auto' }, history), /Explicit operator selection required/);
  assert.throws(() => check(operator, {}));
  assert.throws(() => check(operator, { ...history, qualifiedReleaseSha: 'b'.repeat(40) }));
  assert.throws(() => check(operator, { ...history, fullDiskReadbackVerifiedInClosedClient: false }));
  assert.throws(() => check(operator, { ...history, sourceHardlinkRecords: ['other'] }));
  assert.throws(() => check(operator, history), /7b9dddf2/);

  // The real inventory stays offsite. Only the correct independent archive gets as far as its digest check.
  const current = { ...operator, expectedPreviousRevision: release1000InstalledRevision,
    stoppedArchive: { ...operator.stoppedArchive, sha256: 'aff9d44afa3eb7ed53d41f5e43efdaddf07ca8bcc6dc182c95a5b077fd53a4df' } };
  const checkInstalled = (op, receipt = history) => validateManualTransfer(op, receipt, revision, release1000InstalledRevision);
  assert.throws(() => checkInstalled(current), /7b9dddf2/);
  assert.throws(() => checkInstalled(operator), /2fe00900/);
  for (const sha256 of ['d'.repeat(64), '05e20747d19df432afdc48914a69f42bf4bbc27c69c41e40baf672fd8d3b26e5']) {
    assert.throws(() => checkInstalled({ ...current, stoppedArchive: { ...current.stoppedArchive, sha256 } }),
      /Wrong 1\.14\.1000 rollback archive/);
  }
  assert.throws(() => checkInstalled(current, { ...history, archiveReferences: [history.archiveReferences[0], current.stoppedArchive] }),
    /Rollback archive must be independent/);

  const installed1002 = { ...operator, expectedPreviousRevision: release1002InstalledRevision,
    stoppedArchive: { ...operator.stoppedArchive, sha256: '9228290a4311bf8d7fa1b27ad4697d77c8b94904f08d21ba4f549c45e41984e1' } };
  const check1002 = op => validateManualTransfer(op, history, revision, release1002InstalledRevision);
  assert.throws(() => check1002(installed1002), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), '4b95ff2fa330387a0aa641eac44cbce82804ea21333354b3769b928f79f9dc2a']) {
    assert.throws(() => check1002({ ...installed1002, stoppedArchive: { ...installed1002.stoppedArchive, sha256 } }),
      /Wrong 1\.14\.1002 rollback archive/);
  }

  const rollback1007 = { ...operator.stoppedArchive, sha256: '9454148c40c336de94fd1c995ed0baf92e7fe19b7d85e31bafb3c4d462262a39' };
  const check1007 = (stoppedArchive, receipt = history) => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1007InstalledRevision, stoppedArchive }, receipt, revision, release1007InstalledRevision);
  assert.throws(() => check1007(rollback1007), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), installed1002.stoppedArchive.sha256]) {
    assert.throws(() => check1007({ ...rollback1007, sha256 }), /Wrong 1\.14\.1007 rollback archive/);
  }
  assert.throws(() => check1007(rollback1007, { ...history, archiveReferences: [history.archiveReferences[0], rollback1007] }),
    /Rollback archive must be independent/);

  const rollback1008 = { ...operator.stoppedArchive, sha256: 'a3918ee72e043669651a323a0b84555102bd557d0cf6fcd7fabbbe508fdeb820' };
  const check1008 = (stoppedArchive, receipt = history) => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1008InstalledRevision, stoppedArchive }, receipt, revision, release1008InstalledRevision);
  assert.throws(() => check1008(rollback1008), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), rollback1007.sha256]) {
    assert.throws(() => check1008({ ...rollback1008, sha256 }), /Wrong 1\.14\.1008 rollback archive/);
  }
  assert.throws(() => check1008(rollback1008, { ...history, archiveReferences: [history.archiveReferences[0], rollback1008] }),
    /Rollback archive must be independent/);

  const rollback1009 = { ...operator.stoppedArchive, sha256: 'aadd4e7ab6c628127f2af2b3ab50abfe44f53a856c2c0138a9aaa4b6bea781ec' };
  const check1009 = (stoppedArchive, receipt = history) => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1009InstalledRevision, stoppedArchive }, receipt, revision, release1009InstalledRevision);
  assert.throws(() => check1009(rollback1009), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), rollback1008.sha256]) {
    assert.throws(() => check1009({ ...rollback1009, sha256 }), /Wrong 1\.14\.1009 rollback archive/);
  }
  assert.throws(() => check1009(rollback1009, { ...history, archiveReferences: [history.archiveReferences[0], rollback1009] }),
    /Rollback archive must be independent/);

  const rollback1010 = { ...operator.stoppedArchive, sha256: '9474d7c3cfe5589e2778e3a74c394df696d71e80ac091af99302f90514e5e370' };
  const check1010 = (stoppedArchive, receipt = history) => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1010InstalledRevision, stoppedArchive }, receipt, revision, release1010InstalledRevision);
  assert.throws(() => check1010(rollback1010), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), rollback1009.sha256]) {
    assert.throws(() => check1010({ ...rollback1010, sha256 }), /Wrong 1\.14\.1010 rollback archive/);
  }
  assert.throws(() => check1010(rollback1010, { ...history, archiveReferences: [history.archiveReferences[0], rollback1010] }),
    /Rollback archive must be independent/);

  const rollback1011 = { ...operator.stoppedArchive, sha256: 'ae7a3d3688a36a98f20a9df9caf541e062eaf75655a11a2fc552198bbcc726ec' };
  const check1011 = (stoppedArchive, receipt = history) => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1011InstalledRevision, stoppedArchive }, receipt, revision, release1011InstalledRevision);
  assert.throws(() => check1011(rollback1011), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), rollback1010.sha256]) {
    assert.throws(() => check1011({ ...rollback1011, sha256 }), /Wrong 1\.14\.1011 rollback archive/);
  }
  assert.throws(() => check1011(rollback1011, { ...history, archiveReferences: [history.archiveReferences[0], rollback1011] }),
    /Rollback archive must be independent/);

  const rollback1012 = { ...operator.stoppedArchive, sha256: '3a146d89c5b0c75b51b4280311cc4e35b22f4db0ee1d5a8d48f4b850c423a2d9' };
  const check1012 = (stoppedArchive, receipt = history) => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1012InstalledRevision, stoppedArchive }, receipt, revision, release1012InstalledRevision);
  assert.throws(() => check1012(rollback1012), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), rollback1011.sha256]) {
    assert.throws(() => check1012({ ...rollback1012, sha256 }), /Wrong 1\.14\.1012 rollback archive/);
  }
  assert.throws(() => check1012(rollback1012, { ...history, archiveReferences: [history.archiveReferences[0], rollback1012] }),
    /Rollback archive must be independent/);

  const rollback1014 = { ...operator.stoppedArchive, sha256: '3ae11029ea386d00a7b22727e54ba7533060e67377a101eff3e1b7489daf4020' };
  const check1014 = stoppedArchive => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1014InstalledRevision, stoppedArchive }, history, revision, release1014InstalledRevision);
  assert.throws(() => check1014(rollback1014), /7b9dddf2/);
  assert.throws(() => check1014({ ...rollback1014, sha256: 'f'.repeat(64) }), /Wrong 1\.14\.1014 rollback archive/);
  const rollback1013 = { ...operator.stoppedArchive, sha256: '84c8d1c2c5e351f2b7614e8f13dfa424adbd825389d87e4af75c252320617a84' };
  const check1013 = (stoppedArchive, receipt = history) => validateManualTransfer(
    { ...operator, expectedPreviousRevision: release1013InstalledRevision, stoppedArchive }, receipt, revision, release1013InstalledRevision);
  assert.throws(() => check1013(rollback1013), /7b9dddf2/);
  for (const sha256 of ['d'.repeat(64), rollback1012.sha256]) {
    assert.throws(() => check1013({ ...rollback1013, sha256 }), /Wrong 1\.14\.1013 rollback archive/);
  }
  assert.throws(() => check1013(rollback1013, { ...history, archiveReferences: [history.archiveReferences[0], rollback1013] }),
    /Rollback archive must be independent/);
});
test('admits only the replayed unified migration sources and catalog', () => {
  const root = resolve('.');
  const baseline = JSON.parse(readFileSync(join(root, 'scripts/deployment-baseline-unified.json'), 'utf8'));
  assert.throws(() => validateReviewedBaseline(baseline, root), /Reviewed unified migration source changed/u);
  assert.throws(() => validateReviewedBaseline({
    ...baseline, expectedMigration: baseline.expectedMigration.split('+').slice(0, -1).join('+'),
  }, root), /Exact reviewed unified migration set/);
  assert.throws(() => validateReviewedBaseline({
    ...baseline, expectedReleaseSeeds: baseline.expectedReleaseSeeds.slice(1),
  }, root), /Reviewed unified baseline differs/);
});
const env = { COMPUTERNAME: 'XSENUS', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'Xsenus/PayPlanner',
  GITHUB_REF: 'refs/heads/main', GITHUB_JOB: 'deploy', GITHUB_SHA: revision, GITHUB_WORKFLOW_SHA: revision,
  GITHUB_WORKFLOW_REF: 'Xsenus/PayPlanner/.github/workflows/deploy.yml@refs/heads/main', GITHUB_EVENT_NAME: 'push',
  GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', OUT_DIR: 'out', ARTIFACT_NEEDS_JSON: JSON.stringify({
    frontend: { result: 'success', outputs: { 'frontend-artifact-id': 'xsenus-local-v1:' + 'b'.repeat(64) } },
    'backend-format': { result: 'success', outputs: {} },
    backend: { result: 'success', outputs: { 'backend-artifact-id': 'xsenus-local-v1:' + 'c'.repeat(64), 'manifest-sha': 'd'.repeat(64) } },
  }) };

function catalogStartingAt(releaseId) {
  const current = readFileSync(resolve('backend/AppReleases/releases.json'));
  const releaseStart = current.indexOf(Buffer.from(`\n  {\n    "releaseId": "${releaseId}",`));
  assert.ok(releaseStart > 0);
  return Buffer.concat([Buffer.from('['), current.subarray(releaseStart)]);
}

test('redeploys the exact installed 1.14.976 catalog without replaying the six migrations or release seeds', t => {
  const catalog = catalogStartingAt('2026-12-12-payplanner-workflow');
  const input = fixture(t, false, false, catalog);
  const file = 'scripts/deployment-baseline-1.14.976-installed.json';
  const baseline = JSON.parse(readFileSync(resolve(file)));
  copyFileSync(resolve(file), join(input.root, file));
  input.operator.expectedPreviousRevision = release976InstalledRevision;
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, release976InstalledRevision);
  assert.equal(plan.expectedMigration, null);
  assert.deepEqual(plan.expectedReleaseSeeds, []);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, []);
  const source = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-case-workflow.json')));
  const delta = JSON.parse(readFileSync(resolve('scripts/deploy-case-workflow-delta.json')));
  const expectedRows = [...source.expectedBaselineMigrationRows, ...delta.migrations.added]
    .sort((a, b) => a.MigrationId < b.MigrationId ? -1 : a.MigrationId > b.MigrationId ? 1 : 0);
  assert.equal(expectedRows.length, 273);
  assert.deepEqual(plan.expectedBaselineMigrationRows, expectedRows);
  assert.deepEqual(plan.expectedBaselineMigrations, expectedRows.map(row => row.MigrationId));
  for (const change of [
    { expectedMigration: source.expectedMigration }, { expectedReleaseSeeds: source.expectedReleaseSeeds },
    { expectedPreviousApiSha256: 'f'.repeat(64) }, { expectedPreviousMigrationsSha256: 'f'.repeat(64) },
    { expectedBaselineMigrationRows: source.expectedBaselineMigrationRows },
  ]) {
    writeFileSync(join(input.root, file), JSON.stringify({ ...baseline, ...change }));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('selects only the reviewed 1.14.972 upgrade with its measured schema and complete release catalog', t => {
  const catalog = catalogStartingAt('2026-12-12-payplanner-workflow');
  const input = fixture(t, false, false, catalog);
  input.operator.expectedPreviousRevision = release972InstalledRevision;
  const review = JSON.parse(readFileSync(resolve('scripts/deploy-case-workflow-review.json')));
  const files = ['scripts/deployment-baseline-case-workflow.json', 'scripts/deploy-case-workflow-delta.json',
    'scripts/deploy-case-workflow-review.json', ...Object.keys(review.migrationSourceFiles)];
  for (const file of files) {
    const dest = join(input.root, file);
    mkdirSync(dirname(dest), { recursive: true });
    // The old approval covers the context and snapshots before the security-center upgrade.
    if (Object.hasOwn(review.migrationSourceFiles, file)) {
      safeRelativePath(file);
      writeFileSync(dest, execFileSync('git', ['cat-file', 'blob', `${release978InstalledRevision}:${file}`],
        { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }));
    } else copyFileSync(resolve(file), dest);
  }
  const { plan } = createPlan(input);
  assert.equal(plan.expectedBaselineMigrationRows.length, 267);
  assert.deepEqual(plan.expectedMigration.split('+'), review.migrationIds);
  assert.deepEqual(plan.expectedReleaseSeeds, JSON.parse(catalog).slice(0, 4));
  assert.equal(plan.expectedProtectedTables.length, 16);
  const source = Object.keys(review.migrationSourceFiles).find(file => file.includes('AddManualCaseJournalsPostgreSql.cs'));
  writeFileSync(join(input.root, source), '// unreviewed change');
  assert.throws(() => createPlan(input), /Reviewed unified migration source changed/u);
  copyFileSync(resolve(source), join(input.root, source));
  writeFileSync(join(input.root, files[1]), '{}');
  assert.throws(() => createPlan(input), /Reviewed unified schema fixture changed/u);
});

function fixture(t, candidate = false, annual = false, initialCatalog = Buffer.from('[{"releaseId":"published","version":"1.0.0"}]')) {
  const root = mkdtempSync(join(tmpdir(), 'pp-ci-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  for (const name of ['deploy-vps.sh', 'deploy-db-proof.py', 'deploy-history-source-proof.py', 'deploy-stopped-source-proof.py', 'deploy-roadmap-candidate-review.json', 'deploy-roadmap-candidate-delta.json', 'deploy-act-annual-review.json', 'deploy-act-annual-delta.json']) {
    writeFileSync(join(root, 'scripts', name), readFileSync(resolve('scripts', name)));
  }
  mkdirSync(join(root, 'out/be/AppReleases'), { recursive: true });
  mkdirSync(join(root, 'out/fe'), { recursive: true });
  const baseline = JSON.parse(readFileSync(resolve('scripts/deployment-baseline.json'), 'utf8'));
  let releases = initialCatalog;
  if (annual) {
    Object.assign(baseline, JSON.parse(readFileSync(resolve('scripts/deployment-baseline-act-annual.json'), 'utf8')));
    const catalog = readFileSync(resolve('backend/AppReleases/releases.json'));
    const firstReviewedEntry = '  {\n    "releaseId": ' + JSON.stringify(baseline.expectedReleaseSeeds[0].releaseId) + ',\n';
    const reviewedStart = catalog.indexOf(firstReviewedEntry);
    assert.ok(reviewedStart >= 0, 'Historic annual-act release catalog is missing');
    releases = Buffer.concat([Buffer.from('[\n'), catalog.subarray(reviewedStart)]);
    assert.equal(sha256(releases), baseline.expectedReleaseCatalogSha256);
    for (const source of [
      'backend/PayPlanner.Api.Migrations/Migrations/20261111140000_AddActAnnualNumbering.cs',
      'backend/PayPlanner.Api.Migrations/Migrations/PostgreSql/20261111140010_AddActAnnualNumberingPostgreSql.cs',
    ]) {
      const path = join(root, source);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, readFileSync(resolve(source)));
    }
  } else if (candidate) {
    const current = readFileSync(resolve('backend/AppReleases/releases.json'), 'utf8');
    const firstReviewedEntry = '  {\n    "releaseId": ' + JSON.stringify(baseline.expectedReleaseSeeds[0].releaseId) + ',\n';
    const firstReviewedOffset = current.indexOf(firstReviewedEntry);
    assert.ok(firstReviewedOffset >= 0, 'Historic release catalog is missing');
    releases = Buffer.from('[\n' + current.slice(firstReviewedOffset));
    assert.equal(sha256(releases), reviewedCandidate(root).releaseCatalogSha256);
  }
  if (!candidate && !annual) { baseline.expectedMigration = null; baseline.expectedReleaseSeeds = []; }
  baseline.expectedReleaseCatalogSha256 = sha256(releases);
  writeFileSync(join(root, 'scripts/deployment-baseline-current.json'), JSON.stringify(baseline));
  for (const name of ['PayPlanner.Api.dll', 'PayPlanner.Api.Migrations.dll']) writeFileSync(join(root, 'out/be', name), name);
  writeFileSync(join(root, 'out/be/AppReleases/releases.json'), releases);
  for (const name of ['index.html', 'payplanner-app-cache.js', 'payplanner-worker.js', 'payplanner-push-worker.js']) writeFileSync(join(root, 'out/fe', name), name);
  writeFileSync(join(root, 'out/fe/deploy-revision.txt'), revision + '\n');
  preparePackage(join(root, 'out'), revision);
  const archive = join(root, 'qualified.tar.gz');
  writeFileSync(archive, 'synthetic qualified package');
  const refs = ['base.tar', 'delta.tar'].map(name => {
    const path = join(root, name);
    writeFileSync(path, name);
    return { path, sha256: sha256(Buffer.from(name)), bytes: Buffer.byteLength(name) };
  });
  const historyManifestPath = join(root, 'history-manifest.json');
  writeFileSync(historyManifestPath, '{"schemaVersion":1}');
  const historyManifestSha256 = sha256(readFileSync(historyManifestPath));
  const historyReceiptPath = join(root, 'history-receipt.json');
  writeFileSync(historyReceiptPath, JSON.stringify({ schemaVersion: 2, rootAccepted: true, verifiedOutsideVps: true,
    currentManifestSha256: historyManifestSha256, archiveReferences: refs }));
  return { root, archive, revision, env: { ...env }, platform: 'win32', now: new Date('2026-10-26T09:00:00Z'),
    operator: { authoriseAutomaticMainDelivery: true, historyReceiptPath, historyReceiptSha256: sha256(readFileSync(historyReceiptPath)),
      historyManifestPath, historyManifestSha256 } };
}

test('incremental recovery rechecks all three TARs and binds the accepted previous receipt', t => {
  const input = fixture(t);
  const { operator, root } = input;
  const prior = { ...JSON.parse(readFileSync(operator.historyReceiptPath, 'utf8')),
    fullDiskReadbackVerifiedInClosedClient: true, currentManifestSha256: 'a'.repeat(64),
    baseManifestSha256: 'b'.repeat(64), coverageSha256: 'c'.repeat(64), coverage: { old: 0, file: 1 } };
  const path = join(root, 'prior.json');
  writeFileSync(path, JSON.stringify(prior));
  const third = join(root, 'extra.tar');
  writeFileSync(third, 'new');
  const history = { ...prior, status: 'verified-complete-base-plus-two-deltas-history',
    previousRecoveryReceipt: { path, sha256: sha256(readFileSync(path)) },
    currentManifestSha256: operator.historyManifestSha256, previousManifestSha256: prior.currentManifestSha256,
    qualifiedReleaseSha: revision, authorisedCandidate: revision, previousCoverageSha256: prior.coverageSha256,
    coverage: { old: 0, file: 1, '.': 2 }, archiveReferences: [...prior.archiveReferences,
      { path: third, sha256: sha256(readFileSync(third)), bytes: 3 }] };
  function update() {
    writeFileSync(operator.historyReceiptPath, JSON.stringify(history));
    operator.historyReceiptSha256 = sha256(readFileSync(operator.historyReceiptPath));
  }
  update();
  createPlan(input);
  for (const ref of history.archiveReferences) {
    const raw = readFileSync(ref.path);
    writeFileSync(ref.path, Buffer.alloc(raw.length));
    assert.throws(() => createPlan(input), /archive content differs/);
    writeFileSync(ref.path, raw);
  }
  history.coverage.file = 0;
  update();
  assert.throws(() => createPlan(input), /Reused history coverage differs/);
  history.coverage.file = 1;
  update();
  writeFileSync(path, '{}');
  assert.throws(() => createPlan(input), /Previous recovery receipt changed/);
});

test('binds qualified needs, exact package maps, current history, source pins and stopped phase', t => {
  const input = fixture(t);
  const { plan, qualificationRaw } = createPlan(input);
  const q = JSON.parse(qualificationRaw);
  assert.equal(plan.backupUtc, '20261026T090000Z');
  assert.equal(plan.phase, 'backup');
  assert.equal(plan.expectedProtectedTables.length, 16);
  assert.equal(plan.expectedFrontendRawFileCount, 4);
  assert.equal(q.ciQualified, true);
  assert.equal(q.backendArtifactId, 'xsenus-local-v1:' + 'c'.repeat(64));
  assert.equal(plan.qualificationReceipt.sha256, sha256(qualificationRaw));
  assert.deepEqual(plan.expectedReleaseSeeds, []);
  assert.equal(plan.rollbackAfterStartup, 'halt-for-manual-review');
});

test('qualifies exactly the reviewed eighteen-migration candidate and all 770 release insertions', t => {
  const input = fixture(t, true);
  const { plan, qualificationRaw } = createPlan(input);
  const review = reviewedCandidate(input.root);
  assert.equal(plan.expectedMigration, review.migrationIds.join('+'));
  assert.equal(plan.expectedReleaseSeeds.length, 770);
  assert.deepEqual(plan.expectedReleaseSeeds.slice(0, 5).map(entry => entry.version), ['1.14.912', '1.14.911', '1.14.910', '1.14.909', '1.14.908']);
  assert.ok(plan.expectedReleaseSeeds.slice(0, 5).every(entry => entry.isActive === true));
  assert.deepEqual(plan.expectedReleaseSeeds, JSON.parse(readFileSync(join(input.root, 'out/be/AppReleases/releases.json'), 'utf8')).slice(0, 770));
  assert.equal(plan.expectedReleaseCatalogSha256, review.releaseCatalogSha256);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
});

test('new catalog additions do not inherit the historical candidate admission', t => {
  const input = fixture(t, true);
  const path = join(input.root, 'scripts/deployment-baseline-current.json');
  const baseline = JSON.parse(readFileSync(path, 'utf8'));
  baseline.expectedReleaseCatalogSha256 = sha256(Buffer.concat([readFileSync(resolve('backend/AppReleases/releases.json')), Buffer.from('\n')]));
  assert.notEqual(baseline.expectedReleaseCatalogSha256, reviewedCandidate(input.root).releaseCatalogSha256);
  writeFileSync(path, JSON.stringify(baseline));
  assert.throws(() => createPlan(input), /Reviewed candidate catalog differs/);
});

test('candidate admission rejects partial/reordered migrations, catalog or seed substitutions', t => {
  const input = fixture(t, true);
  const original = JSON.parse(readFileSync(join(input.root, 'scripts/deployment-baseline-current.json'), 'utf8'));
  const ids = reviewedCandidate(input.root).migrationIds;
  for (const mutate of [
    value => { value.expectedMigration = ids.slice(0, -1).join('+'); },
    value => { value.expectedMigration = [...ids].reverse().join('+'); },
    value => { value.expectedMigration += '+unreviewed'; },
    value => { value.previousRevision = 'b'.repeat(40); },
    value => { value.expectedReleaseCatalogSha256 = 'c'.repeat(64); },
    value => { value.expectedReleaseSeeds.pop(); },
    value => { value.expectedReleaseSeeds.reverse(); },
    value => { value.expectedReleaseSeeds[0].items[0].text += ' changed'; },
    value => { value.expectedReleaseSeeds[0].isActive = !value.expectedReleaseSeeds[0].isActive; },
  ]) {
    const changed = structuredClone(original); mutate(changed);
    assert.throws(() => validateReviewedBaseline(changed, input.root));
  }
});

test('review and schema fixtures are immutable while LF and CRLF preserve approval', t => {
  const input = fixture(t, true);
  const baseline = JSON.parse(readFileSync(join(input.root, 'scripts/deployment-baseline-current.json'), 'utf8'));
  const reviewPath = join(input.root, 'scripts/deploy-roadmap-candidate-review.json');
  const raw = readFileSync(reviewPath, 'utf8');
  writeFileSync(reviewPath, raw.replaceAll('\n', '\r\n'));
  validateReviewedBaseline(baseline, input.root);
  const changed = JSON.parse(raw); changed.releaseSeedsCount++;
  writeFileSync(reviewPath, JSON.stringify(changed));
  assert.throws(() => validateReviewedBaseline(baseline, input.root), /admission changed/);
  writeFileSync(reviewPath, raw);
  const path = join(input.root, 'scripts/deploy-roadmap-candidate-delta.json');
  const delta = JSON.parse(readFileSync(path, 'utf8')); delta.columns.added[0].type = 'unreviewed';
  writeFileSync(path, JSON.stringify(delta));
  assert.throws(() => validateReviewedBaseline(baseline, input.root), /schema fixture changed/);
});

test('schema int64 boundaries are checked without JavaScript precision loss', t => {
  const input = fixture(t, true);
  const baseline = JSON.parse(readFileSync(join(input.root, 'scripts/deployment-baseline-current.json'), 'utf8'));
  const path = join(input.root, 'scripts/deploy-roadmap-candidate-delta.json');
  const original = readFileSync(path, 'utf8');
  assert.ok(original.includes('9223372036854775807'));
  assert.equal(Number('9223372036854775807'), Number('9223372036854775806'));
  writeFileSync(path, original.replace('9223372036854775807', '9223372036854775806'));
  assert.throws(() => validateReviewedBaseline(baseline, input.root), /schema fixture changed/);
});

test('admits only the specifically reviewed additive payment attempt migration', t => {
  const input = fixture(t);
  const path = join(input.root, 'scripts/deployment-baseline-current.json');
  const baseline = JSON.parse(readFileSync(path, 'utf8'));
  baseline.expectedMigration = '20261027005432_AddPaymentCreateAttempts';
  writeFileSync(path, JSON.stringify(baseline));
  assert.equal(createPlan(input).plan.expectedMigration, baseline.expectedMigration);
  baseline.expectedMigration = '20261027005432_AddPaymentCreateAttempts+20261027014154_AddPersonalChatHistory';
  writeFileSync(path, JSON.stringify(baseline));
  assert.equal(createPlan(input).plan.expectedMigration, baseline.expectedMigration);
  baseline.expectedMigration += '_unexpected';
  writeFileSync(path, JSON.stringify(baseline));
  assert.throws(() => createPlan(input), /Only the reviewed additive migration/);
  baseline.expectedMigration = 'another-migration';
  writeFileSync(path, JSON.stringify(baseline));
  assert.throws(() => createPlan(input), /Only the reviewed additive migration/);
});

test('rejects local context, wrong workflow identity, untrusted host, non-main and invalid run', () => {
  for (const [key, value] of [['GITHUB_ACTIONS', 'false'], ['COMPUTERNAME', 'OTHER'], ['GITHUB_SHA', 'b'.repeat(40)],
    ['GITHUB_WORKFLOW_SHA', 'b'.repeat(40)], ['GITHUB_JOB', 'backend'], ['GITHUB_REF', 'refs/heads/feature'], ['GITHUB_RUN_ID', '0'], ['OUT_DIR', '../other']]) {
    assert.throws(() => qualifiedContext({ ...env, [key]: value }, revision, 'win32'), undefined, key);
  }
  assert.throws(() => qualifiedContext(env, 'main', 'win32'));
});

test('missing or non-object producer needs fail closed with a fixed diagnostic', () => {
  for (const value of [undefined, 'null', '[]', '"not producer results"', 'false', '123']) {
    assert.throws(() => qualifiedContext({ ...env, ARTIFACT_NEEDS_JSON: value }, revision, 'win32'),
      /Actual mandatory producer needs are required/);
  }
});

test('the actual workflow inventory and archive commands satisfy the exact Linux package consumer', t => {
  const input = fixture(t);
  const output = join(input.root, 'out');
  for (const name of ['deployment-manifest.json', 'SHA256SUMS', 'deployment-files.nul']) rmSync(join(output, name));
  rmSync(input.archive);
  mkdirSync(join(output, 'fe/assets'));
  writeFileSync(join(output, 'fe/assets/русский файл.js'), 'qualified unicode asset');
  mkdirSync(join(output, 'deploy'));
  writeFileSync(join(output, 'deploy/unrelated.sh'), 'must stay outside the application archive');
  for (const name of ['prepare-deployment-package.mjs', 'xsenus-artifact-store.mjs', 'verify-xsenus-runner.mjs']) {
    writeFileSync(join(input.root, 'scripts', name), readFileSync(resolve('scripts', name)));
  }
  const steps = parseWorkflow(readFileSync(resolve('.github/workflows/deploy.yml'), 'utf8')).jobs.deploy.steps;
  const inventory = steps.find(step => step.name === 'Prepare qualified deployment package');
  const archive = steps.find(step => step.name === 'Create tarball');
  assert.ok(inventory, 'The real workflow must prepare its deployment manifest');
  const expand = script => script.replaceAll('${{ env.OUT_DIR }}', 'out')
    .replaceAll('${{ env.TAR_NAME }}', 'qualified.tar.gz').replaceAll('${{ github.sha }}', revision);
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const run = script => {
    const result = spawnSync(bash, ['--noprofile', '--norc', '-c', 'set -euo pipefail\n' + script], {
      cwd: input.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result;
  };
  run(expand(inventory.run) + '\n' + expand(archive.run));
  const prepared = createPlan(input);
  writeFileSync(join(input.root, 'installer-plan.json'), JSON.stringify(prepared.plan));
  writeFileSync(join(input.root, 'ci-qualification.json'), prepared.qualificationRaw);
  const installer = readFileSync(resolve('scripts/deploy-vps.sh'), 'utf8').replaceAll('\r\n', '\n');
  const consumer = /package_check\(\) \{\n[^\n]*<<'PY'\n([\s\S]*?)\nPY\n\}/.exec(installer);
  assert.ok(consumer, 'Exercise the real package admission body without service or database phases');
  const verify = () => spawnSync('python', ['-B', '-', join(input.root, 'installer-plan.json'),
    input.root, input.archive, revision], { input: consumer[1], encoding: 'utf8', timeout: 20000, windowsHide: true });
  const accepted = verify();
  assert.equal(accepted.status, 0, accepted.stderr || accepted.error?.message);
  const manifest = JSON.parse(readFileSync(join(output, 'deployment-manifest.json'), 'utf8'));
  assert.ok(manifest.files.some(file => file.path === 'fe/assets/русский файл.js'));
  assert.equal(prepared.plan.archive.sha256, sha256(readFileSync(input.archive)));
  assert.ok(!manifest.files.some(file => file.path.startsWith('deploy/')));
  // The former workflow's recursive root tar must remain rejected even when
  // the manifest exists and every individual application byte is qualified.
  run('tar -czf qualified.tar.gz -C out .');
  const legacyPlan = { ...prepared.plan, archive: { sha256: sha256(readFileSync(input.archive)), bytes: lstatSync(input.archive).size } };
  writeFileSync(join(input.root, 'installer-plan.json'), JSON.stringify(legacyPlan));
  const rejected = verify();
  assert.equal(rejected.status, 1, rejected.stderr || rejected.error?.message);
  assert.match(rejected.stderr, /AssertionError/);
  assert.ok(readdirSync(output).includes('deploy'));
});

test('failed or cancelled producer jobs cannot authorise deployment', () => {
  for (const name of ['frontend', 'backend-format', 'backend']) {
    const needs = JSON.parse(env.ARTIFACT_NEEDS_JSON);
    needs[name].result = 'failure';
    assert.throws(() => qualifiedContext({ ...env, ARTIFACT_NEEDS_JSON: JSON.stringify(needs) }, revision, 'win32'), /producer gates/);
  }
});

test('changed package bytes or unreviewed release catalog cannot qualify', t => {
  const input = fixture(t);
  writeFileSync(join(input.root, 'out/fe/index.html'), 'changed');
  assert.throws(() => createPlan(input), /changed after preparation/);
});

test('a missing private authorisation cannot stop production', t => {
  const input = fixture(t);
  input.operator.authoriseAutomaticMainDelivery = false;
  assert.throws(() => createPlan(input), /operator authorisation/);
});

test('changed recovery archive or history receipt fails before stopping production', t => {
  const input = fixture(t);
  writeFileSync(join(input.root, 'base.tar'), 'XXXXXXXX');
  assert.throws(() => createPlan(input), /Recovery archive content/);
  writeFileSync(input.operator.historyReceiptPath, '{}');
  assert.throws(() => createPlan(input), /history receipt changed/);
});

function annualActFixture(t) {
  return fixture(t, false, true);
}

test('admits the exact annual-act migration and all 29 separately active release notes', t => {
  const input = annualActFixture(t);
  const review = reviewedActAnnual(input.root);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, '9dc737ed3ae1b586789bbfcee34036db6e8bb728');
  assert.equal(plan.expectedBaselineMigrations.length, 227);
  assert.deepEqual(review.migrationIds, ['20261111140010_AddActAnnualNumberingPostgreSql']);
  assert.equal(plan.expectedReleaseSeeds.length, 29);
  assert.ok(plan.expectedReleaseSeeds.every(seed => seed.isActive));
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version),
    Array.from({ length: 29 }, (_, index) => `1.14.${943 - index}`));
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
});

test('rejects changed annual-act baseline, ordering, catalog and release contents', t => {
  const mutations = [baseline => { baseline.previousRevision = 'b'.repeat(40); },
    baseline => { baseline.expectedPreviousApiSha256 = 'c'.repeat(64); },
    baseline => { baseline.expectedReleaseSeeds.pop(); },
    baseline => { baseline.expectedReleaseSeeds.reverse(); },
    baseline => { baseline.expectedReleaseSeeds[0].isActive = false; },
    baseline => { baseline.expectedReleaseSeeds[0].items[0].text = 'unreviewed'; }];
  for (const mutate of mutations) {
    const input = annualActFixture(t);
    const path = join(input.root, 'scripts/deployment-baseline-current.json');
    const baseline = JSON.parse(readFileSync(path, 'utf8'));
    mutate(baseline);
    writeFileSync(path, JSON.stringify(baseline));
    assert.throws(() => createPlan(input), /Reviewed annual-act/);
  }
});

test('rejects changed annual migration source, reviewed profile or exact schema fixture', t => {
  for (const name of ['backend/PayPlanner.Api.Migrations/Migrations/20261111140000_AddActAnnualNumbering.cs',
    'backend/PayPlanner.Api.Migrations/Migrations/PostgreSql/20261111140010_AddActAnnualNumberingPostgreSql.cs',
    'scripts/deploy-act-annual-review.json', 'scripts/deploy-act-annual-delta.json']) {
    const input = annualActFixture(t);
    const path = join(input.root, name);
    const raw = readFileSync(path);
    if (name.endsWith('review.json')) {
      const review = JSON.parse(raw);
      review.releaseSeedsCount += 1;
      writeFileSync(path, JSON.stringify(review));
    } else {
      writeFileSync(path, Buffer.concat([raw, Buffer.from('unreviewed')]));
    }
    assert.throws(() => createPlan(input), /Reviewed annual-act/);
  }
});

function installedAnnualActFixture(t) {
  const input = annualActFixture(t);
  const path = join(input.root, 'scripts/deployment-baseline-current.json');
  const baseline = JSON.parse(readFileSync(path, 'utf8'));
  const delta = JSON.parse(readFileSync(join(input.root, 'scripts/deploy-act-annual-delta.json'), 'utf8'));
  baseline.expectedMigration = null;
  baseline.expectedReleaseSeeds = [];
  baseline.expectedBaselineMigrations.push(delta.migrations.added[0].MigrationId);
  baseline.expectedBaselineMigrations.sort();
  baseline.expectedBaselineMigrationRows.push(delta.migrations.added[0]);
  baseline.expectedBaselineMigrationRows.sort((left, right) => left.MigrationId.localeCompare(right.MigrationId));
  baseline.expectedBaselineMigrationIdsSha256 = sha256(canonicalBytes(baseline.expectedBaselineMigrations).subarray(0, -1));
  writeFileSync(path, JSON.stringify(baseline));
  return { input, path, baseline };
}

test('plans an update without migrations over the exact installed 228-migration history', t => {
  const { input, baseline } = installedAnnualActFixture(t);
  const { plan } = createPlan(input);
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrations.length, 228);
  assert.deepEqual(plan.expectedBaselineMigrationRows, baseline.expectedBaselineMigrationRows);
});

test('rejects reordered or substituted installed migrations and incomplete history rows', t => {
  const { input, path, baseline } = installedAnnualActFixture(t);
  const mutations = [
    plan => { plan.expectedBaselineMigrations.reverse(); },
    plan => {
      plan.expectedBaselineMigrations[0] = '00000000000000_UnreviewedMigration';
      plan.expectedBaselineMigrationRows[0].MigrationId = plan.expectedBaselineMigrations[0];
    },
    plan => { plan.expectedBaselineMigrationRows.reverse(); },
    plan => { delete plan.expectedBaselineMigrationRows[0].ProductVersion; },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(baseline);
    mutate(changed);
    changed.expectedBaselineMigrationIdsSha256 = sha256(canonicalBytes(changed.expectedBaselineMigrations).subarray(0, -1));
    writeFileSync(path, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Expected (?:exact|full|ordered) installed annual-act migration/);
  }
});


test('admits the exact Andrey migration baseline and rejects changed sources, releases or migrations', t => {
  const root = resolve('.');
  const baseline = JSON.parse(readFileSync(join(root, 'scripts/deployment-baseline-andrey.json'), 'utf8'));
  const reviewedRevision = '2f64e5edadc2deb2f2babca7a3c521d65b684b83';
  const reviewedRoot = mkdtempSync(join(tmpdir(), 'pp-ci-andrey-'));
  t.after(() => rmSync(reviewedRoot, { recursive: true, force: true }));
  mkdirSync(join(reviewedRoot, 'scripts'));
  for (const file of ['deploy-andrey-review.json', 'deploy-andrey-delta.json']) {
    copyFileSync(join(root, 'scripts', file), join(reviewedRoot, 'scripts', file));
  }
  const { migrationSourceFiles } = JSON.parse(readFileSync(join(reviewedRoot, 'scripts/deploy-andrey-review.json'), 'utf8'));
  for (const source of Object.keys(migrationSourceFiles)) {
    safeRelativePath(source);
    const bytes = execFileSync('git', ['cat-file', 'blob', `${reviewedRevision}:${source}`], { cwd: root, windowsHide: true });
    const target = join(reviewedRoot, source);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  assert.doesNotThrow(() => validateReviewedBaseline(baseline, reviewedRoot));
  assert.equal(baseline.expectedMigration.split('+').length, 39);
  const catalog = readFileSync(join(root, 'backend/AppReleases/releases.json'));
  const start = catalog.indexOf('  {\n    "releaseId": "2026-12-03-invoice-menu-counter",\n');
  assert.ok(start > 0);
  const previousCatalog = Buffer.concat([Buffer.from('[\n'), catalog.subarray(start)]);
  assert.equal(sha256(previousCatalog), baseline.expectedReleaseCatalogSha256);
  const releases = JSON.parse(previousCatalog);
  const entries = releases.slice(0, 12);
  assert.equal(entries[0].version, '1.14.965');
  assert.ok(entries.every(entry => entry.isActive));
  const published = releases.filter(entry => entry.isActive)
    .sort((left, right) => Date.parse(right.releasedAt) - Date.parse(left.releasedAt));
  assert.deepEqual(published.slice(0, entries.length), entries);
  assert.throws(() => validateReviewedBaseline({
    ...baseline, expectedReleaseSeeds: baseline.expectedReleaseSeeds.slice(0, -1),
  }, reviewedRoot), /baseline differs/u);
  const incomplete = baseline.expectedMigration.split('+');
  incomplete.splice(-2, 1);
  assert.throws(() => validateReviewedBaseline({ ...baseline, expectedMigration: incomplete.join('+') }, reviewedRoot),
    /Exact reviewed unified migration set required/u);
  const model = join(reviewedRoot, 'backend/Data/PaymentContext.cs');
  writeFileSync(model, '\n', { flag: 'a' });
  assert.throws(() => validateReviewedBaseline(baseline, reviewedRoot),
    /Reviewed unified migration source changed: backend\/Data\/PaymentContext\.cs/u);
});

test('selects the reviewed 267-row Andrey source only for the pinned operator revision', t => {
  const current = readFileSync(resolve('backend/AppReleases/releases.json'));
  const oldCatalog = current.indexOf(Buffer.from('\n  {\n    "releaseId": "2026-12-04-crm-follow-up",'));
  assert.ok(oldCatalog > 0);
  const catalog = Buffer.concat([Buffer.from('['), current.subarray(oldCatalog)]);
  const input = fixture(t, false, false, catalog);
  const path = join(input.root, 'scripts/deployment-baseline-andrey-installed.json');
  const raw = readFileSync(resolve('scripts/deployment-baseline-andrey-installed.json'));
  const baseline = JSON.parse(raw);
  writeFileSync(path, raw);
  assert.notEqual(createPlan(input).plan.previousRevision, andreyInstalledRevision);
  input.operator.expectedPreviousRevision = andreyInstalledRevision;
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, andreyInstalledRevision);
  assert.equal(plan.expectedBaselineMigrationRows.length, 267);
  assert.equal(plan.expectedMigration, null);
  const approved = JSON.parse(catalog)[0];
  assert.equal(approved.releaseId, '2026-12-04-crm-follow-up');
  assert.equal(approved.version, '1.14.966');
  assert.equal(approved.items.length, 7);
  assert.deepEqual(approved.items[5], {
    type: 'fixed',
    text: 'Оплату со способом «Безналичная оплата» CRM учитывает в банковском журнале. Кассовый ордер формируется для наличных платежей.',
  });
  assert.deepEqual(plan.expectedReleaseSeeds, [approved]);
  const qualification = JSON.parse(qualificationRaw);
  assert.deepEqual(qualification.expectedReleaseSeeds, [approved]);
  assert.equal(qualification.activeReleaseJsonSha256, sha256(catalog));
  assert.equal(qualification.backendPackageFiles['AppReleases/releases.json'], sha256(catalog));
  const mutations = [
    value => { value.expectedBaselineMigrationRows.at(-1).ProductVersion = 'unreviewed'; },
    value => { value.expectedPreviousMigrationsSha256 = 'b'.repeat(64); },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds[0].items[5].text = 'unreviewed'; },
    value => { value.expectedReleaseSeeds[0].items.reverse(); },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(path, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/u);
  }
  const changedCatalog = fixture(t, false, false, Buffer.concat([catalog, Buffer.from('\n')]));
  writeFileSync(join(changedCatalog.root, 'scripts/deployment-baseline-andrey-installed.json'), raw);
  changedCatalog.operator.expectedPreviousRevision = andreyInstalledRevision;
  assert.throws(() => createPlan(changedCatalog), /Review all release catalog changes/u);
  changedCatalog.operator.expectedPreviousRevision = 'e'.repeat(40);
  assert.throws(() => createPlan(changedCatalog), /No reviewed baseline for the requested source revision/u);
});


test('selects the verified CRM follow-up revision and its exact next release', t => {
  const current = readFileSync(resolve('backend/AppReleases/releases.json'));
  const oldCatalog = current.indexOf(Buffer.from('\n  {\n    "releaseId": "2026-12-04-deadline-and-invoice-due-date",'));
  assert.ok(oldCatalog > 0);
  const catalog = Buffer.concat([Buffer.from('['), current.subarray(oldCatalog)]);
  const input = fixture(t, false, false, catalog);
  const file = 'scripts/deployment-baseline-crm-follow-up.json';
  const baseline = JSON.parse(readFileSync(resolve(file)));
  writeFileSync(join(input.root, file), JSON.stringify(baseline));
  input.operator.expectedPreviousRevision = crmFollowUpInstalledRevision;

  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, crmFollowUpInstalledRevision);
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 267);
  const approved = JSON.parse(catalog)[0];
  assert.equal(approved.version, '1.14.967');
  assert.equal(approved.items.length, 2);
  assert.deepEqual(plan.expectedReleaseSeeds, [approved]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, [approved]);

  baseline.expectedPreviousApiSha256 = 'b'.repeat(64);
  writeFileSync(join(input.root, file), JSON.stringify(baseline));
  assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/u);
});

for (const [installedVersion, installedRevision, version, releaseId, itemCount, migrationCount = 267] of [
  ['1.14.967', release967InstalledRevision, '1.14.968', '2026-12-05-task-billing-review-resume', 1],
  ['1.14.968', release968InstalledRevision, '1.14.969', '2026-12-05-task-review-counters-login', 3],
  ['1.14.969', release969InstalledRevision, '1.14.970', '2026-12-06-task-billing-wizard', 3],
  ['1.14.970', release970InstalledRevision, '1.14.971', '2026-12-07-task-header-max-overdue', 2],
  ['1.14.971', release971InstalledRevision, '1.14.972', '2026-12-07-invoice-installment-task-actions', 4],
  ['1.14.972', release972InstalledRevision, '1.14.973', '2026-12-08-client-payment-links-yandex', 2],
  ['1.14.976-2546aa67f', audit976InstalledRevision, '1.14.977', '2026-12-13-payplanner-crm-feedback', 8, 273],
  ['1.14.977', release977InstalledRevision, '1.14.978', '2026-12-13-payplanner-case-calendar-contacts', 7, 273],
  ['1.14.979', release979InstalledRevision, '1.14.980', '2026-12-15-payplanner-acts-invoices-payments', 7, 274],
  ['1.14.980', release980InstalledRevision, '1.14.981', '2026-12-15-payplanner-postal-tracking', 4, 274],
  ['1.14.981', release981InstalledRevision, '1.14.982', '2026-12-16-payplanner-postal-pause', 2, 274],
  ['1.14.982-881005871', testSpeedInstalledRevision, '1.14.983', '2026-12-16-payplanner-invoice-view', 1, 274],
  ['1.14.983-9b91fa9ee', viteInstalledRevision, '1.14.984', '2026-12-17-payplanner-hearing-attendance', 9, 274],
  ['1.14.984', release984InstalledRevision, '1.14.985', '2026-12-17-payplanner-court-lookup-offer-vat', 5, 274],
  ['1.14.985', release985InstalledRevision, '1.14.986', '2026-12-17-payplanner-admin-assigned-deadline', 3, 274],
  ['1.14.986', release986InstalledRevision, '1.14.987', '2026-12-17-payplanner-result-approval-print', 4, 274],
  ['1.14.987', release987InstalledRevision, '1.14.988', '2026-12-18-payplanner-approval-recovery', 3, 274],
  ['1.14.988', release988InstalledRevision, '1.14.989', '2026-12-18-payplanner-configurable-approval', 3, 274],
  ['1.14.989', release989InstalledRevision, '1.14.990', '2026-12-18-payplanner-court-calendar', 3, 274],
  ['1.14.990', release990InstalledRevision, '1.14.991', '2026-12-18-payplanner-calendar-filter', 1, 274],
  ['1.14.991', release991InstalledRevision, '1.14.992', '2026-12-20-payplanner-calendar-chat', 2, 274],
  ['1.14.992', release992InstalledRevision, '1.14.993', '2026-12-21-payplanner-contracts-court-planning-post', 4, 274],
  ['1.14.993', release993InstalledRevision, '1.14.994', '2026-12-21-payplanner-court-automation', 4, 274],
  ['1.14.994', release994InstalledRevision, '1.14.995', '2026-12-21-payplanner-schedule-invoice', 5, 274],
  ['1.14.995', release995InstalledRevision, '1.14.996', '2026-12-22-payplanner-court-assignment', 7, 274],
  ['1.14.996', release996InstalledRevision, '1.14.997', '2026-12-26-payplanner-installment-update', 1, 274],
  ['1.14.1000', release1000InstalledRevision, '1.14.1001', '2026-12-27-payplanner-contractor-payment-case', 2, 277],
  ['1.14.1001', release1001InstalledRevision, '1.14.1002', '2026-12-28-payplanner-invoice-case-and-workflows', 4, 277],
]) test(`selects the reviewed ${installedVersion} source and binds the exact ${version} release`, t => {
  const catalog = catalogStartingAt(releaseId);
  const input = fixture(t, false, false, catalog);
  const file = `scripts/deployment-baseline-${installedVersion}-installed.json`;
  const baseline = JSON.parse(readFileSync(resolve(file)));
  const path = join(input.root, file);
  writeFileSync(path, JSON.stringify(baseline));
  input.operator.expectedPreviousRevision = installedRevision;

  const { plan, qualificationRaw } = createPlan(input);
  const seed = JSON.parse(catalog)[0];
  assert.equal(plan.previousRevision, installedRevision);
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, migrationCount);
  assert.equal(plan.expectedProtectedTables.length, 16);
  assert.equal(seed.version, version);
  assert.equal(seed.items.length, itemCount);
  assert.deepEqual(plan.expectedReleaseSeeds, [seed]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, [seed]);
  assert.equal(plan.expectedReleaseCatalogSha256, sha256(catalog));

  for (const mutate of [
    value => { value.expectedPreviousApiSha256 = 'b'.repeat(64); },
    value => { value.expectedPreviousMigrationsSha256 = 'b'.repeat(64); },
    value => { value.expectedBaselineMigrationRows.at(-1).ProductVersion = 'unreviewed'; },
    value => { value.expectedProtectedTables[value.expectedProtectedTables.length - 1] = 'UnreviewedProtectedTable'; },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed release item'; },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(path, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/u);
  }

  const changedCatalog = fixture(t, false, false, Buffer.concat([catalog, Buffer.from('\n')]));
  writeFileSync(join(changedCatalog.root, file), JSON.stringify(baseline));
  changedCatalog.operator.expectedPreviousRevision = installedRevision;
  assert.throws(() => createPlan(changedCatalog), /Review all release catalog changes/u);
});

test('1.14.977 has exactly one reviewed entry over the audited 1.14.976 release', () => {
  const baseline = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.976-2546aa67f-installed.json')));
  validateReviewedBaseline(baseline, resolve('.'));
  const current = catalogStartingAt('2026-12-13-payplanner-crm-feedback');
  assert.equal(sha256(current), baseline.expectedReleaseCatalogSha256);
  const installed = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.976-installed.json')));
  const previous = catalogStartingAt('2026-12-12-payplanner-workflow');
  assert.equal(sha256(previous), installed.expectedReleaseCatalogSha256);
  assert.deepEqual(JSON.parse(current), [...baseline.expectedReleaseSeeds, ...JSON.parse(previous)]);
  assert.deepEqual(baseline.expectedBaselineMigrationRows, installed.expectedBaselineMigrationRows);
});

test('1.14.978 has exactly one reviewed entry over the installed 1.14.977 release', () => {
  const baseline = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.977-installed.json')));
  validateReviewedBaseline(baseline, resolve('.'));
  const current = catalogStartingAt('2026-12-13-payplanner-case-calendar-contacts');
  assert.equal(sha256(current), baseline.expectedReleaseCatalogSha256);
  const installed = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.976-2546aa67f-installed.json')));
  const previous = catalogStartingAt('2026-12-13-payplanner-crm-feedback');
  assert.equal(sha256(previous), installed.expectedReleaseCatalogSha256);
  assert.deepEqual(JSON.parse(current), [...baseline.expectedReleaseSeeds, ...JSON.parse(previous)]);
  assert.deepEqual(baseline.expectedBaselineMigrationRows, installed.expectedBaselineMigrationRows);
});

test('1.14.979 preserves all 273 installed migration rows and adds exactly one reviewed release entry', () => {
  const candidate = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-security-center.json')));
  const installed = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.978-installed.json')));
  const source = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.977-installed.json')));
  assert.equal(candidate.previousRevision, '1ae00787b782f1faea18164f26f0f9b5c02a1396');
  assert.deepEqual(candidate, { ...installed, expectedMigration: '20261214080905_AddSecurityCenterPostgreSql' });
  assert.equal(installed.expectedMigration, null);
  assert.equal(candidate.expectedBaselineMigrationRows.length, 273);
  assert.deepEqual(candidate.expectedBaselineMigrationRows, source.expectedBaselineMigrationRows);
  assert.deepEqual(candidate.expectedBaselineMigrations, source.expectedBaselineMigrations);
  const previous = catalogStartingAt('2026-12-13-payplanner-case-calendar-contacts');
  const current = catalogStartingAt('2026-12-14-payplanner-security-center');
  assert.equal(sha256(previous), source.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), candidate.expectedReleaseCatalogSha256);
  assert.deepEqual(candidate.expectedReleaseSeeds.map(seed => seed.version), ['1.14.979']);
  assert.deepEqual(JSON.parse(current), [...candidate.expectedReleaseSeeds, ...JSON.parse(previous)]);
});

test('rejects dropping, extending or redirecting the security migration even with the approved catalog', t => {
  const candidate = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-security-center.json')));
  const installed = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.978-installed.json')));
  for (const patch of [{ expectedMigration: null }, { expectedMigration: securityCenterMigration + '+extra' },
    { previousRevision: release977InstalledRevision }]) {
    assert.throws(() => validateReviewedBaseline({ ...candidate, ...patch }, resolve('.')), /exact security-center migration/);
  }
  for (const key of ['expectedPreviousApiSha256', 'expectedPreviousMigrationsSha256', 'expectedReleaseCatalogSha256']) {
    assert.throws(() => validateReviewedBaseline({ ...candidate, [key]: 'f'.repeat(64) }, resolve('.')), /security-center baseline differs/);
  }
  const input = fixture(t, false, false, catalogStartingAt('2026-12-14-payplanner-security-center'));
  input.operator.expectedPreviousRevision = release978InstalledRevision;
  const profile = join(input.root, 'scripts/deployment-baseline-security-center.json');
  writeFileSync(profile, JSON.stringify(candidate));
  const source = join(input.root, 'scripts/deployment-baseline-1.14.978-installed.json');
  writeFileSync(source, JSON.stringify({ ...installed, expectedBaselineMigrationRows: [] }));
  assert.throws(() => createPlan(input), /Installed 1.14.978 evidence differs/);
  writeFileSync(source, JSON.stringify(installed));
  writeFileSync(join(input.root, 'scripts/deploy-security-center-review.json'), '{}');
  assert.throws(() => createPlan(input), /Reviewed unified admission changed/);
});

test('admits the measured security-center upgrade only with its exact review, sources and schema delta', t => {
  const catalog = catalogStartingAt('2026-12-14-payplanner-security-center');
  const input = fixture(t, false, false, catalog);
  input.operator.expectedPreviousRevision = release978InstalledRevision;
  const reviewFile = 'scripts/deploy-security-center-review.json';
  const deltaFile = 'scripts/deploy-security-center-delta.json';
  const review = JSON.parse(readFileSync(resolve(reviewFile)));
  for (const file of [reviewFile, deltaFile, 'scripts/deployment-baseline-1.14.978-installed.json',
    'scripts/deployment-baseline-security-center.json', ...Object.keys(review.migrationSourceFiles)]) {
    safeRelativePath(file);
    const target = join(input.root, file);
    mkdirSync(dirname(target), { recursive: true });
    // Check the old deployment against its reviewed sources, before the three corrections migrations.
    if (Object.hasOwn(review.migrationSourceFiles, file)) {
      writeFileSync(target, execFileSync('git', ['cat-file', 'blob', `${release996InstalledRevision}:${file}`],
        { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }));
    } else copyFileSync(resolve(file), target);
  }
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, release978InstalledRevision);
  assert.equal(plan.expectedMigration, securityCenterMigration);
  assert.deepEqual(plan.expectedReleaseSeeds, [JSON.parse(catalog)[0]]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.equal(plan.expectedProtectedTables.length, 16);
  const migration = `backend/PayPlanner.Api.Migrations/Migrations/PostgreSql/${securityCenterMigration}.cs`;
  for (const [file, message] of [[migration, /migration source changed/], [deltaFile, /schema fixture changed/],
    [reviewFile, /unified admission changed/]]) {
    writeFileSync(join(input.root, file), '{}');
    assert.throws(() => createPlan(input), message);
    copyFileSync(resolve(file), join(input.root, file));
  }
});

test('1.14.996 to 1.14.1000 requires the three measured migrations, their sources and four exact releases', t => {
  const catalog = catalogStartingAt('2026-12-27-payplanner-termination-debt');
  const input = fixture(t, false, false, catalog);
  input.operator.expectedPreviousRevision = release996InstalledRevision;
  const reviewFile = 'scripts/deploy-corrections-review.json';
  const deltaFile = 'scripts/deploy-corrections-delta.json';
  const baselineFile = 'scripts/deployment-baseline-corrections.json';
  const review = JSON.parse(readFileSync(resolve(reviewFile)));
  const baseline = JSON.parse(readFileSync(resolve(baselineFile)));
  // The 277-migration profile predates InvoiceCreateReceipts. Use the last
  // published model for this historical plan, including after a tampering probe.
  const priorModel = new Set([
    'backend/Data/PaymentContext.cs',
    'backend/PayPlanner.Api.Migrations/Migrations/PaymentContextModelSnapshot.cs',
    'backend/PayPlanner.Api.Migrations/Migrations/PostgreSql/PostgreSqlPaymentContextModelSnapshot.cs',
  ]);
  const restore = file => {
    safeRelativePath(file);
    const target = join(input.root, file);
    mkdirSync(dirname(target), { recursive: true });
    if (priorModel.has(file)) {
      const bytes = execFileSync('git', ['cat-file', 'blob', `${release1013InstalledRevision}:${file}`],
        { cwd: resolve('.'), windowsHide: true });
      assert.equal(sha256(bytes), review.migrationSourceFiles[file]);
      writeFileSync(target, bytes);
    } else {
      copyFileSync(resolve(file), target);
    }
  };
  for (const file of [reviewFile, deltaFile, baselineFile, ...Object.keys(review.migrationSourceFiles)]) restore(file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, release996InstalledRevision);
  assert.equal(plan.expectedMigration, correctionMigrations);
  assert.deepEqual(plan.expectedReleaseSeeds, JSON.parse(catalog).slice(0, 4));
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.equal(plan.expectedProtectedTables.length, 16);
  assert.throws(() => validateReviewedBaseline({ ...baseline, previousRevision: 'f'.repeat(40) }, input.root),
    /Unexpected corrections source/);
  for (const patch of [
    { expectedMigration: review.migrationIds.slice(1).join('+') },
    { expectedMigration: correctionMigrations + '+unreviewed' },
    { expectedReleaseSeeds: baseline.expectedReleaseSeeds.slice(1) },
    { expectedBaselineMigrations: baseline.expectedBaselineMigrations.slice(1) },
  ]) {
    writeFileSync(join(input.root, baselineFile), JSON.stringify({ ...baseline, ...patch }));
    assert.throws(() => createPlan(input));
  }
  copyFileSync(resolve(baselineFile), join(input.root, baselineFile));
  for (const [file, message] of [
    ...review.migrationIds.map(id => [`backend/PayPlanner.Api.Migrations/Migrations/PostgreSql/${id}.cs`, /migration source changed/]),
    ...[...priorModel].map(file => [file, /migration source changed/]),
    [deltaFile, /schema fixture changed/], [reviewFile, /unified admission changed/],
  ]) {
    writeFileSync(join(input.root, file), '{}');
    assert.throws(() => createPlan(input), message);
    restore(file);
  }
  assert.equal(createPlan(input).plan.expectedMigration, correctionMigrations);
});

test('1.14.1007 keeps the 1.14.1002 schema and catalog and qualifies exactly five releases', t => {
  const file = 'scripts/deployment-baseline-1.14.1002-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1001-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-28-payplanner-invoice-case-and-workflows');
  const through1006 = catalogStartingAt('2026-12-27-case-finance-workbook');
  const current = catalogStartingAt('2026-12-28-payplanner-task-links-and-service-acts');
  const input = fixture(t, false, false, current);
  input.operator.expectedPreviousRevision = release1002InstalledRevision;
  const target = join(input.root, file);
  copyFileSync(resolve(file), target);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, 'f16aa96a8678ccfd26d3eb32d73b892d08f4aaa3');
  assert.equal(plan.expectedPreviousApiSha256, '577d1e8d4ffc31e6e08d160fd8ff350a6c9f3722794589a6536bfc5596bc724c');
  assert.equal(plan.expectedPreviousMigrationsSha256, '516c7d7005c6b7613f470ddf57532f001000815003619f04b4e7e1037941ae5b');
  assert.equal(plan.expectedMigration, null);
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(through1006), 'e97e5e520fdc5be1fdc4d4792b92bab6a5625ab415eaca9bc2e2d3fb467600bd');
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedBaselineMigrationRows, previous.expectedBaselineMigrationRows);
  assert.deepEqual(plan.expectedBaselineMigrations, previous.expectedBaselineMigrations);
  assert.equal(plan.expectedBaselineMigrationIdsSha256, previous.expectedBaselineMigrationIdsSha256);
  assert.deepEqual(plan.expectedProtectedTables, previous.expectedProtectedTables);
  assert.deepEqual(plan.expectedAddedProtectedTables, []);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version),
    ['1.14.1007', '1.14.1006', '1.14.1005', '1.14.1004', '1.14.1003']);
  assert.deepEqual(JSON.parse(through1006), [...plan.expectedReleaseSeeds.slice(1), ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);

  const stale = fixture(t, false, false, through1006);
  stale.operator.expectedPreviousRevision = release1002InstalledRevision;
  copyFileSync(resolve(file), join(stale.root, file));
  assert.throws(() => createPlan(stale), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds.shift(); },
    value => { value.expectedReleaseSeeds.reverse(); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed release item'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.at(-1).ProductVersion = 'unreviewed'; },
    value => { value.expectedPreviousApiSha256 = previous.expectedPreviousApiSha256; },
    value => { value.expectedPreviousMigrationsSha256 = previous.expectedPreviousMigrationsSha256; },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1008 accepts only the task contract review on the installed 1.14.1007 package', t => {
  const file = 'scripts/deployment-baseline-1.14.1007-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1002-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-28-payplanner-task-links-and-service-acts');
  const current = catalogStartingAt('2026-12-28-payplanner-task-contract-review');
  const prepare = catalog => {
    const input = fixture(t, false, false, catalog);
    input.operator.expectedPreviousRevision = release1007InstalledRevision;
    copyFileSync(resolve(file), join(input.root, file));
    return input;
  };
  const input = prepare(current);
  const target = join(input.root, file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, 'b752d13b82250e4b239ed9b6725599c66b047b45');
  assert.equal(plan.expectedPreviousApiSha256, 'f31dc7ce44e2a8bfd1628ae17d32001f69e28565a18bc5e68ddf006934b5f816');
  assert.equal(plan.expectedPreviousMigrationsSha256, '1f6d148e3ed9a9830ef297e83de8740a486f01a16bbb457adb802076a3017e66');
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  for (const key of ['expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy', 'minimumRemainingBytes']) {
    assert.deepEqual(plan[key], previous[key], key);
  }
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1008']);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.throws(() => createPlan(prepare(oldCatalog)), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds.push(previous.expectedReleaseSeeds[0]); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed change'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.pop(); },
    value => { value.expectedPreviousApiSha256 = previous.expectedPreviousApiSha256; },
    value => { value.expectedPreviousMigrationsSha256 = previous.expectedPreviousMigrationsSha256; },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1009 accepts only the termination and bulk task fixes on the installed 1.14.1008 package', t => {
  const file = 'scripts/deployment-baseline-1.14.1008-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1007-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-28-payplanner-task-contract-review');
  const current = catalogStartingAt('2026-12-29-payplanner-termination-client-link');
  const prepare = catalog => {
    const input = fixture(t, false, false, catalog);
    input.operator.expectedPreviousRevision = release1008InstalledRevision;
    copyFileSync(resolve(file), join(input.root, file));
    return input;
  };
  const input = prepare(current);
  const target = join(input.root, file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, '37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28');
  assert.equal(plan.expectedPreviousApiSha256, '9dd9a8328b6ebd1951d6d449adf06c478ef276858e35e493e98500a270122739');
  assert.equal(plan.expectedPreviousMigrationsSha256, '4c95c22e6d8a5dbf7b6d09ba5d835290539df44a68012fa06cb5418621af8afd');
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  for (const key of ['expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy', 'minimumRemainingBytes']) {
    assert.deepEqual(plan[key], previous[key], key);
  }
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1009']);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.throws(() => createPlan(prepare(oldCatalog)), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds.push(previous.expectedReleaseSeeds[0]); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed change'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.pop(); },
    value => { value.expectedPreviousApiSha256 = 'f'.repeat(64); },
    value => { value.expectedPreviousMigrationsSha256 = 'f'.repeat(64); },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1010 accepts only the MAX task notification changes on the installed 1.14.1009 package', t => {
  const file = 'scripts/deployment-baseline-1.14.1009-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1008-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-29-payplanner-termination-client-link');
  const current = catalogStartingAt('2026-12-29-payplanner-max-task-alerts');
  const prepare = catalog => {
    const input = fixture(t, false, false, catalog);
    input.operator.expectedPreviousRevision = release1009InstalledRevision;
    copyFileSync(resolve(file), join(input.root, file));
    return input;
  };
  const input = prepare(current);
  const target = join(input.root, file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, 'b0a59b1017783ef6d1c476d269104786f44c1afd');
  assert.equal(plan.expectedPreviousApiSha256, '08c37f26108d92322da3111776cd3202c3d893ae6e7ea5ae19ae8230f06630ca');
  assert.equal(plan.expectedPreviousMigrationsSha256, '5aa13d6b838aea2dad4a1ede6c9aa66327d9d3a9711de4437a69ed6449b3f2f8');
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  for (const key of ['expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy', 'minimumRemainingBytes']) {
    assert.deepEqual(plan[key], previous[key], key);
  }
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1010']);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.throws(() => createPlan(prepare(oldCatalog)), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds.push(previous.expectedReleaseSeeds[0]); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed change'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.pop(); },
    value => { value.expectedPreviousApiSha256 = 'f'.repeat(64); },
    value => { value.expectedPreviousMigrationsSha256 = 'f'.repeat(64); },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1011 accepts only the calendar and scheduling changes on the installed 1.14.1010 package', t => {
  const file = 'scripts/deployment-baseline-1.14.1010-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1009-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-29-payplanner-max-task-alerts');
  const current = catalogStartingAt('2026-12-29-payplanner-calendar-scope');
  const prepare = catalog => {
    const input = fixture(t, false, false, catalog);
    input.operator.expectedPreviousRevision = release1010InstalledRevision;
    copyFileSync(resolve(file), join(input.root, file));
    return input;
  };
  const input = prepare(current);
  const target = join(input.root, file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, '434d1b80e5c791fdbf1fd789387ec670185081d6');
  assert.equal(plan.expectedPreviousApiSha256, '1068d5ecf52560bd75066e6b95b85eb02b172d0e25166fd3143986eef1c8ae08');
  assert.equal(plan.expectedPreviousMigrationsSha256, 'c46687fe436eff7648f92d1864824e628e557f134ef75e0545281f4e10bdba5f');
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  for (const key of ['expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy', 'minimumRemainingBytes']) {
    assert.deepEqual(plan[key], previous[key], key);
  }
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1011']);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.throws(() => createPlan(prepare(oldCatalog)), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds.push(previous.expectedReleaseSeeds[0]); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed change'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.pop(); },
    value => { value.expectedPreviousApiSha256 = 'f'.repeat(64); },
    value => { value.expectedPreviousMigrationsSha256 = 'f'.repeat(64); },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1012 accepts only the payment table and summary filter changes on the installed 1.14.1011 package', t => {
  const file = 'scripts/deployment-baseline-1.14.1011-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1010-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-29-payplanner-calendar-scope');
  const current = catalogStartingAt('2026-12-29-payplanner-calendar-totals');
  const prepare = catalog => {
    const input = fixture(t, false, false, catalog);
    input.operator.expectedPreviousRevision = release1011InstalledRevision;
    copyFileSync(resolve(file), join(input.root, file));
    return input;
  };
  const input = prepare(current);
  const target = join(input.root, file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, '983558e1268d6ef7f2847816ef6f9b9c419f8f7a');
  assert.equal(plan.expectedPreviousApiSha256, 'ecb3a1c8bb917a45c8a7e5faa7506e3ff1889cd9d682d67db1c8c604d2219215');
  assert.equal(plan.expectedPreviousMigrationsSha256, '83318a706a5835bf600be01b242b46750155c642f17fab9ec6a5f2307175e7fa');
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  for (const key of ['expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy', 'minimumRemainingBytes']) {
    assert.deepEqual(plan[key], previous[key], key);
  }
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1012']);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.throws(() => createPlan(prepare(oldCatalog)), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds.push(previous.expectedReleaseSeeds[0]); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed change'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.pop(); },
    value => { value.expectedPreviousApiSha256 = 'f'.repeat(64); },
    value => { value.expectedPreviousMigrationsSha256 = 'f'.repeat(64); },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1013 accepts only the case filters, uploads, act templates and client filters on the installed 1.14.1012 package', t => {
  const file = 'scripts/deployment-baseline-1.14.1012-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1011-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-29-payplanner-calendar-totals');
  const current = catalogStartingAt('2026-12-30-payplanner-case-finance-uploads-acts-clients');
  const prepare = catalog => {
    const input = fixture(t, false, false, catalog);
    input.operator.expectedPreviousRevision = release1012InstalledRevision;
    copyFileSync(resolve(file), join(input.root, file));
    return input;
  };
  const input = prepare(current);
  const target = join(input.root, file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, '031ef6ea338655068d6154f867de41a10c3f0025');
  assert.equal(plan.expectedPreviousApiSha256, '0831d301a1e2ca3e812acd36afdadf50e326f53e1086e1c6bb51da8cdad6cf98');
  assert.equal(plan.expectedPreviousMigrationsSha256, 'e25d38f453f34cce535df32e674491da5fba475cd65249d3727add572dc30873');
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  for (const key of ['expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy', 'minimumRemainingBytes']) {
    assert.deepEqual(plan[key], previous[key], key);
  }
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1013']);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.throws(() => createPlan(prepare(oldCatalog)), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds.push(previous.expectedReleaseSeeds[0]); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed change'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.pop(); },
    value => { value.expectedPreviousApiSha256 = 'f'.repeat(64); },
    value => { value.expectedPreviousMigrationsSha256 = 'f'.repeat(64); },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1014 accepts only the returned task result and act title changes on the installed 1.14.1013 package', t => {
  const file = 'scripts/deployment-baseline-1.14.1013-installed.json';
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1012-installed.json')));
  const oldCatalog = catalogStartingAt('2026-12-30-payplanner-case-finance-uploads-acts-clients');
  const current = catalogStartingAt('2026-12-30-payplanner-task-revision-act-title');
  const prepare = catalog => {
    const input = fixture(t, false, false, catalog);
    input.operator.expectedPreviousRevision = release1013InstalledRevision;
    copyFileSync(resolve(file), join(input.root, file));
    return input;
  };
  const input = prepare(current);
  const target = join(input.root, file);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, '2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282');
  assert.equal(plan.expectedPreviousApiSha256, 'd42fcf0b43c73841f19961cbc69de2d21c201f6670d042b83061e943ad7fbdc3');
  assert.equal(plan.expectedPreviousMigrationsSha256, '694363ea0b3aeac8e2e34360e7d505f574b1a7324583a62207757f0c521809bf');
  assert.equal(plan.expectedMigration, null);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  for (const key of ['expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy', 'minimumRemainingBytes']) {
    assert.deepEqual(plan[key], previous[key], key);
  }
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(current), plan.expectedReleaseCatalogSha256);
  assert.deepEqual(plan.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1014']);
  assert.deepEqual(JSON.parse(current), [...plan.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.throws(() => createPlan(prepare(oldCatalog)), /Review all release catalog changes/);
  const baseline = JSON.parse(readFileSync(target));
  for (const mutate of [
    value => { value.expectedReleaseSeeds = []; },
    value => { value.expectedReleaseSeeds.push(previous.expectedReleaseSeeds[0]); },
    value => { value.expectedReleaseSeeds[0].items[0].text = 'Unreviewed change'; },
    value => { value.expectedMigration = 'unreviewed'; },
    value => { value.expectedBaselineMigrationRows.pop(); },
    value => { value.expectedPreviousApiSha256 = 'f'.repeat(64); },
    value => { value.expectedPreviousMigrationsSha256 = 'f'.repeat(64); },
  ]) {
    const changed = structuredClone(baseline);
    mutate(changed);
    writeFileSync(target, JSON.stringify(changed));
    assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/);
  }
});

test('1.14.1001 preserves all three installed corrections and appends only the contractor payment release', () => {
  const installed = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.1000-installed.json')));
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-corrections.json')));
  const delta = JSON.parse(readFileSync(resolve('scripts/deploy-corrections-delta.json')));
  const catalog = catalogStartingAt('2026-12-27-payplanner-contractor-payment-case');
  const oldCatalog = catalogStartingAt('2026-12-27-payplanner-termination-debt');
  validateReviewedBaseline(installed, resolve('.'));
  assert.equal(installed.previousRevision, '2fe009004d292d253496d43e5c26f4a1fcf4e51e');
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(catalog), installed.expectedReleaseCatalogSha256);
  assert.deepEqual(JSON.parse(catalog), [...installed.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(delta.relations.added.filter(row => row.kind === 'r').map(row => row.name),
    ['InvoiceServiceChanges', 'PaymentContractCorrections', 'PaymentServiceCorrections']);
  assert.deepEqual(installed.expectedBaselineMigrationRows, [...previous.expectedBaselineMigrationRows, ...delta.migrations.added]);
  assert.deepEqual(installed.expectedBaselineMigrations, installed.expectedBaselineMigrationRows.map(row => row.MigrationId));
  assert.equal(sha256(Buffer.from(JSON.stringify(installed.expectedBaselineMigrations))), installed.expectedBaselineMigrationIdsSha256);
  assert.deepEqual(installed.expectedProtectedTables, previous.expectedProtectedTables);
  assert.deepEqual(installed.expectedAddedProtectedTables, []);
  assert.equal(installed.expectedMigration, null);
  for (const patch of [
    { expectedMigration: correctionMigrations }, { expectedMigration: delta.migrations.added[0].MigrationId },
    { expectedBaselineMigrationRows: previous.expectedBaselineMigrationRows }, { expectedBaselineMigrations: previous.expectedBaselineMigrations },
    { previousRevision: release996InstalledRevision }, { expectedReleaseSeeds: previous.expectedReleaseSeeds },
  ]) assert.throws(() => validateReviewedBaseline({ ...installed, ...patch }, resolve('.')));
});

test('1.14.980 preserves the installed security schema and appends only the invoice release', () => {
  const installed = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-1.14.979-installed.json')));
  const previous = JSON.parse(readFileSync(resolve('scripts/deployment-baseline-security-center.json')));
  const catalog = catalogStartingAt('2026-12-15-payplanner-acts-invoices-payments');
  const oldCatalog = catalogStartingAt('2026-12-14-payplanner-security-center');
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(catalog), installed.expectedReleaseCatalogSha256);
  assert.deepEqual(JSON.parse(catalog), [...installed.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(installed.expectedBaselineMigrationRows, [...previous.expectedBaselineMigrationRows,
    { MigrationId: securityCenterMigration, ProductVersion: '9.0.9' }]);
  assert.deepEqual(installed.expectedBaselineMigrations, installed.expectedBaselineMigrationRows.map(row => row.MigrationId));
  assert.equal(sha256(Buffer.from(JSON.stringify(installed.expectedBaselineMigrations))), installed.expectedBaselineMigrationIdsSha256);
  assert.equal(installed.expectedMigration, null);
  assert.throws(() => validateReviewedBaseline({ ...installed, expectedMigration: securityCenterMigration }, resolve('.')));
});

test('1.14.981 preserves all 274 installed migration rows and appends only the postal release', () => {
  checkReleaseWithoutMigration('1.14.980', '1.14.979', catalogStartingAt('2026-12-15-payplanner-postal-tracking'),
    catalogStartingAt('2026-12-15-payplanner-acts-invoices-payments'));
});

test('1.14.982 preserves all 274 installed migration rows and appends only the tracking pause release', () => {
  checkReleaseWithoutMigration('1.14.981', '1.14.980', catalogStartingAt('2026-12-16-payplanner-postal-pause'),
    catalogStartingAt('2026-12-15-payplanner-postal-tracking'));
});

for (const [version, source, releaseId, revision, api, migrations] of [
  ['1.14.982', '1.14.981', '2026-12-16-payplanner-postal-pause', release982InstalledRevision,
    'e745bc97e07d954039168856ccfbfa86c544e445b006ec783a7725365658ffa9', '908910251ec1cfab5266109007199ff2927a50a573d60459a762157b843cea5e'],
  ['1.14.983', '1.14.982-881005871', '2026-12-16-payplanner-invoice-view', release983InstalledRevision,
    '5202ed5c2fba40b0f4be7cbc2b1d5e024480f4bf0aca26c2d7da005c9c924dbf', 'f7c19806a1b21c21168ea6a578a599a400fc275a41e8a07f3f7d83afca40bc88'],
  ['1.14.983-fe10d3ced', '1.14.982-881005871', '2026-12-16-payplanner-invoice-view', backendSpeedInstalledRevision,
    '7993df85569bafc470f8b5a0a90a04eff8899147979bbd887d4239809664fa16', '51883d093fd77751dcf410be3c6df6dead4b1aef99f0247bf2ce720977698c30'],
  ['1.14.983-046ee33af', '1.14.982-881005871', '2026-12-16-payplanner-invoice-view', deploySpeedInstalledRevision,
    '86acc1f8d7ee29bb666e1511fdad358db60389fd938c0bb208ed5e52c112cd39', '8e8d7fa46427d61e9c2cef97bee00e41921841f5c230afd519d397042be015c6'],
]) {
  test(`redeploys ${version} only with the installed schema and byte-identical catalog and without release seeds`, t => {
    const catalog = catalogStartingAt(releaseId);
    const file = `scripts/deployment-baseline-${version}-installed.json`;
    const baseline = JSON.parse(readFileSync(resolve(file)));
    const previous = JSON.parse(readFileSync(resolve(`scripts/deployment-baseline-${source}-installed.json`)));
    const input = fixture(t, false, false, catalog);
    copyFileSync(resolve(file), join(input.root, file));
    input.operator.expectedPreviousRevision = revision;
    const { plan, qualificationRaw } = createPlan(input);
    const qualification = JSON.parse(qualificationRaw);
    assert.equal(plan.previousRevision, revision);
    assert.equal(plan.expectedMigration, null);
    assert.deepEqual(plan.expectedReleaseSeeds, []);
    assert.deepEqual(qualification.expectedReleaseSeeds, []);
    assert.equal(qualification.activeReleaseJsonSha256, previous.expectedReleaseCatalogSha256);
    assert.deepEqual(baseline, { ...previous, previousRevision: revision, expectedReleaseSeeds: [],
      expectedPreviousApiSha256: api,
      expectedPreviousMigrationsSha256: migrations });
    for (const change of [
      { expectedReleaseSeeds: previous.expectedReleaseSeeds }, { expectedMigration: 'unexpected' },
      { expectedPreviousApiSha256: previous.expectedPreviousApiSha256 },
      { expectedPreviousMigrationsSha256: previous.expectedPreviousMigrationsSha256 },
      { expectedBaselineMigrationRows: previous.expectedBaselineMigrationRows.slice(0, -1) },
      { expectedProtectedTables: ['unexpected', ...previous.expectedProtectedTables.slice(1)] },
    ]) {
      writeFileSync(join(input.root, file), JSON.stringify({ ...baseline, ...change }));
      assert.throws(() => createPlan(input), /Reviewed installed Andrey baseline differs/u);
    }
    const changed = fixture(t, false, false, Buffer.concat([catalog, Buffer.from('\n')]));
    copyFileSync(resolve(file), join(changed.root, file));
    changed.operator.expectedPreviousRevision = revision;
    assert.throws(() => createPlan(changed), /Review all release catalog changes/u);
  });
}

test('1.14.983 preserves the installed migration rows and appends only the invoice view release', () => {
  checkReleaseWithoutMigration('1.14.982-881005871', '1.14.982', catalogStartingAt('2026-12-16-payplanner-invoice-view'),
    catalogStartingAt('2026-12-16-payplanner-postal-pause'));
});

test('1.14.984 preserves the installed migration rows and appends only the hearing release', () => {
  checkReleaseWithoutMigration('1.14.983-9b91fa9ee', '1.14.983-046ee33af', catalogStartingAt('2026-12-17-payplanner-hearing-attendance'),
    catalogStartingAt('2026-12-16-payplanner-invoice-view'));
});

test('1.14.985 preserves the installed migration rows and appends only the court and VAT release', () => {
  checkReleaseWithoutMigration('1.14.984', '1.14.983-9b91fa9ee', catalogStartingAt('2026-12-17-payplanner-court-lookup-offer-vat'),
    catalogStartingAt('2026-12-17-payplanner-hearing-attendance'));
});

test('1.14.986 preserves the installed migration rows and appends only the admin deadline release', () => {
  checkReleaseWithoutMigration('1.14.985', '1.14.984', catalogStartingAt('2026-12-17-payplanner-admin-assigned-deadline'),
    catalogStartingAt('2026-12-17-payplanner-court-lookup-offer-vat'));
});

test('1.14.987 preserves the installed migration rows and appends only the completion and print release', () => {
  checkReleaseWithoutMigration('1.14.986', '1.14.985', catalogStartingAt('2026-12-17-payplanner-result-approval-print'),
    catalogStartingAt('2026-12-17-payplanner-admin-assigned-deadline'));
});

test('1.14.988 preserves the installed migration rows and appends only the approval recovery release', () => {
  checkReleaseWithoutMigration('1.14.987', '1.14.986', catalogStartingAt('2026-12-18-payplanner-approval-recovery'),
    catalogStartingAt('2026-12-17-payplanner-result-approval-print'));
});

test('1.14.989 preserves the installed migration rows and appends only the configurable approval release', () => {
  checkReleaseWithoutMigration('1.14.988', '1.14.987', catalogStartingAt('2026-12-18-payplanner-configurable-approval'),
    catalogStartingAt('2026-12-18-payplanner-approval-recovery'));
});

test('1.14.990 preserves the installed migration rows and appends only the court and calendar release', () => {
  checkReleaseWithoutMigration('1.14.989', '1.14.988', catalogStartingAt('2026-12-18-payplanner-court-calendar'),
    catalogStartingAt('2026-12-18-payplanner-configurable-approval'));
});

test('1.14.991 preserves the installed migration rows and appends only the calendar filter release', () => {
  checkReleaseWithoutMigration('1.14.990', '1.14.989', catalogStartingAt('2026-12-18-payplanner-calendar-filter'),
    catalogStartingAt('2026-12-18-payplanner-court-calendar'));
});

test('1.14.992 preserves the installed migration rows and appends only the calendar and chat release', () => {
  checkReleaseWithoutMigration('1.14.991', '1.14.990', catalogStartingAt('2026-12-20-payplanner-calendar-chat'),
    catalogStartingAt('2026-12-18-payplanner-calendar-filter'));
});

test('1.14.993 preserves the installed migration rows and appends only the contracts, court, planning and postal release', () => {
  checkReleaseWithoutMigration('1.14.992', '1.14.991', catalogStartingAt('2026-12-21-payplanner-contracts-court-planning-post'),
    catalogStartingAt('2026-12-20-payplanner-calendar-chat'));
});

test('1.14.994 preserves the installed migration rows and appends only the court automation release', () => {
  checkReleaseWithoutMigration('1.14.993', '1.14.992', catalogStartingAt('2026-12-21-payplanner-court-automation'),
    catalogStartingAt('2026-12-21-payplanner-contracts-court-planning-post'));
});

test('1.14.995 preserves the installed migration rows and appends only the schedule and invoice release', () => {
  checkReleaseWithoutMigration('1.14.994', '1.14.993', catalogStartingAt('2026-12-21-payplanner-schedule-invoice'),
    catalogStartingAt('2026-12-21-payplanner-court-automation'));
});

test('1.14.996 preserves the installed migration rows and appends only the court assignment release', () => {
  checkReleaseWithoutMigration('1.14.995', '1.14.994', catalogStartingAt('2026-12-22-payplanner-court-assignment'),
    catalogStartingAt('2026-12-21-payplanner-schedule-invoice'));
});

test('1.14.997 preserves the installed migration rows and appends only the installment update release', () => {
  checkReleaseWithoutMigration('1.14.996', '1.14.995', catalogStartingAt('2026-12-26-payplanner-installment-update'),
    catalogStartingAt('2026-12-22-payplanner-court-assignment'));
});

function checkReleaseWithoutMigration(source, priorSource, catalog, oldCatalog) {
  const installed = JSON.parse(readFileSync(resolve(`scripts/deployment-baseline-${source}-installed.json`)));
  const previous = JSON.parse(readFileSync(resolve(`scripts/deployment-baseline-${priorSource}-installed.json`)));
  validateReviewedBaseline(installed, resolve('.'));
  assert.equal(sha256(oldCatalog), previous.expectedReleaseCatalogSha256);
  assert.equal(sha256(catalog), installed.expectedReleaseCatalogSha256);
  assert.deepEqual(JSON.parse(catalog), [...installed.expectedReleaseSeeds, ...JSON.parse(oldCatalog)]);
  assert.deepEqual(installed.expectedBaselineMigrationRows, previous.expectedBaselineMigrationRows);
  assert.deepEqual(installed.expectedBaselineMigrations, previous.expectedBaselineMigrations);
  assert.equal(installed.expectedBaselineMigrationIdsSha256, previous.expectedBaselineMigrationIdsSha256);
  assert.deepEqual(installed.expectedProtectedTables, previous.expectedProtectedTables);
  assert.equal(installed.expectedMigration, null);
  assert.throws(() => validateReviewedBaseline({ ...installed, expectedMigration: securityCenterMigration }, resolve('.')));
}

test('REL-02 rejects an unreviewed catalog under the installed 1.14.1009 approval', t => {
  const current = readFileSync(resolve('backend/AppReleases/releases.json'));
  const input = fixture(t, false, false, current);
  const file = 'scripts/deployment-baseline-1.14.1009-installed.json';
  copyFileSync(resolve(file), join(input.root, file));
  input.operator.expectedPreviousRevision = release1009InstalledRevision;
  assert.throws(() => createPlan(input), /Review all release catalog changes before delivery/u);
});

test('REL-02 rejects the combined catalog under the installed 1.14.1010 calendar approval', t => {
  const current = readFileSync(resolve('backend/AppReleases/releases.json'));
  const input = fixture(t, false, false, current);
  const file = 'scripts/deployment-baseline-1.14.1010-installed.json';
  copyFileSync(resolve(file), join(input.root, file));
  input.operator.expectedPreviousRevision = release1010InstalledRevision;
  assert.throws(() => createPlan(input), /Review all release catalog changes before delivery/u);
});

test('invoice receipts require the installed 1.14.1014 binaries, a single measured migration and all 94 release seeds', t => {
  const catalog = catalogStartingAt('2026-12-29-payplanner-calendar-replies');
  const input = fixture(t, false, false, catalog);
  input.operator.expectedPreviousRevision = release1014InstalledRevision;
  const file = 'scripts/deployment-baseline-invoice-receipts.json';
  const reviewFile = 'scripts/deploy-invoice-receipts-review.json';
  const deltaFile = 'scripts/deploy-invoice-receipts-delta.json';
  const review = JSON.parse(readFileSync(resolve(reviewFile)));
  const expected = JSON.parse(readFileSync(resolve(file)));
  const restore = source => {
    safeRelativePath(source);
    mkdirSync(dirname(join(input.root, source)), { recursive: true });
    copyFileSync(resolve(source), join(input.root, source));
  };
  for (const source of [file, reviewFile, deltaFile, ...Object.keys(review.migrationSourceFiles)]) restore(source);
  const { plan, qualificationRaw } = createPlan(input);
  assert.equal(plan.previousRevision, release1014InstalledRevision);
  assert.equal(plan.expectedMigration, invoiceReceiptsMigration);
  assert.equal(plan.expectedBaselineMigrationRows.length, 277);
  assert.deepEqual(plan.expectedReleaseSeeds, JSON.parse(catalog).slice(0, 94));
  assert.deepEqual(JSON.parse(qualificationRaw).expectedReleaseSeeds, plan.expectedReleaseSeeds);
  assert.equal(plan.expectedProtectedTables.length, 16);
  for (const patch of [
    { previousRevision: release1013InstalledRevision },
    { expectedMigration: null }, { expectedMigration: correctionMigrations },
    { expectedReleaseSeeds: plan.expectedReleaseSeeds.slice(1) },
    { expectedReleaseSeeds: [...plan.expectedReleaseSeeds].reverse() },
    { expectedBaselineMigrationRows: plan.expectedBaselineMigrationRows.slice(1) },
    { expectedPreviousApiSha256: 'f'.repeat(64) }, { expectedPreviousMigrationsSha256: 'e'.repeat(64) },
  ]) assert.throws(() => validateReviewedBaseline({ ...expected, ...patch }, input.root),
    /Invoice receipts require|baseline differs/);
  for (const source of [reviewFile, deltaFile, ...Object.keys(review.migrationSourceFiles)]) {
    writeFileSync(join(input.root, source), '{}');
    assert.throws(() => createPlan(input), /admission changed|schema fixture changed|migration source changed/);
    restore(source);
  }
});
