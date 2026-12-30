import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { requireTrustedHost } from './verify-xsenus-runner.mjs';
import { sha256 } from './prepare-deployment-package.mjs';
import { canonicalBytes, safeRelativePath } from './xsenus-artifact-store.mjs';

const candidateReviewSha = 'b658e5982d94b6631ea1898a2ce8465651910324fe1c06a2c1a0fb81d7f81c4f';
const candidateDeltaFileSha = '9e67d6e315ac1bf11f05ffb324de4584842954844df7e627e0925d550841e386';
const actAnnualMigration = '20261111140010_AddActAnnualNumberingPostgreSql';
const actAnnualReviewSha = '9178f693eb92ce8cd66a6825e12f32efbfc2c8ac876a24ed56c890ec9dcce918';
const unifiedFirstMigration = '20261130180407_AddContractTerminationProcessesPostgreSql';
const unifiedReviewSha = '7c59cd1631149441035d240fc2f50a6b928e99052100c6e07f064adfc0f0e3bc';
const andreyReviewSha = '53a0947304176aebb049b8b87f200d5425635a4a435357d246747c3ca9c097a8';
const andreyLastMigration = '20261203153001_AddTaskObserverSubscriptionsPostgres';
export const andreyInstalledRevision = '0ebcb3ca06ef55dcc81df6cf7d9b1d8701c15c60';
export const crmFollowUpInstalledRevision = 'cb0acfda16708b0077b5d7bb0b0ab3dbe3f4dc66';
export const release967InstalledRevision = '05708a5eb775dbfef27f6a3654b47e822bae0792';
export const release968InstalledRevision = '6ed290fc0bb5e6ab98a8b09caaa41bee0f56f58c';
export const release969InstalledRevision = 'b1861a89252e4d9fb0826315cea4b9ba4c0ecaf0';
export const release970InstalledRevision = '794d3cd30f3a598ed5fd08b5663b19e14a8f39dd';
export const release971InstalledRevision = '36e1e3ef543f0794cd9eafb7a65efb2d39aa9492';
export const release972InstalledRevision = 'dd15272c5011c3febeccaefe231ec457a24df665';
export const release976InstalledRevision = '5d1520e802ff5c02b0b249ef342e82a0898b16ab';
export const audit976InstalledRevision = '2546aa67f6f753a2791671e18f4215ec66c136b9';
export const release977InstalledRevision = '1d22c130013436b8f493225ddc7b2b9ee2b20ae0';
export const release978InstalledRevision = '1ae00787b782f1faea18164f26f0f9b5c02a1396';
export const release979InstalledRevision = '4d1517ac6c222fa121ab6aefff6bea4039117a27';
export const release980InstalledRevision = '96399d57a600b6690ddbe2ef54e0bb2ed8722d07';
export const release981InstalledRevision = '9dcae78b33ba42ff447b2120e5ce8f6e94c4f577';
export const release982InstalledRevision = '785fb75c08b60bbc8c180c2e3bc95abc6b6c3b50';
export const testSpeedInstalledRevision = '88100587115ffd2363fab2105cb5df2a3912475f';
export const release983InstalledRevision = '57bb12270800d22ac0d320d35a80355ffe747a39';
export const backendSpeedInstalledRevision = 'fe10d3cedd3218a11d83266ac74e9a9d7965b13a';
export const deploySpeedInstalledRevision = '046ee33af6f8dd8747dd92be09eb78f5b8296f63';
export const viteInstalledRevision = '9b91fa9eed15e0174bf786f4ac40f7069bcb843a';
export const release984InstalledRevision = '402f8904d00d336af7fcfc545cd47f4b39928413';
export const release985InstalledRevision = '6c4e3c7c8c971ee34d7acaaeb66d91781e0cde65';
export const release986InstalledRevision = '3b734bdee63494ad5529dd1c253220ca0effd6af';
export const release987InstalledRevision = 'f0a996a5b2e683998ca6f358fd0fa63ff7209d41';
export const release988InstalledRevision = 'f337f41e23368ac423eadbe6d196bfcc183748cb';
export const release989InstalledRevision = '169662a38ed735e0ba558228165a4453b68e199b';
export const release990InstalledRevision = '738954ecf0baa2a78277e3680e1a4716668ceb75';
export const release991InstalledRevision = 'e9fbf827844451d0f3cbafc27d3f4e59ee1ad080';
export const release992InstalledRevision = 'bb0d3ee40d888e0275d4d22f1d819fb8dda4d05d';
export const release993InstalledRevision = '6917f53b1bb7dfaf4c37f5022e500215901ef5ac';
export const release994InstalledRevision = 'fc809afec7489199ee8e3551732490f2bfe73b1e';
export const release995InstalledRevision = '1bf2edb90dce31347de9197b9aac94444fb44c55';
export const release996InstalledRevision = 'aa866289fec50ce9f36d1bcf1a4dcdb4428ce98d';
export const release1000InstalledRevision = '2fe009004d292d253496d43e5c26f4a1fcf4e51e';
export const release1001InstalledRevision = 'bc3cd01c42f7faad04bc706b9f3bdae9d46ef48c';
export const release1002InstalledRevision = 'f16aa96a8678ccfd26d3eb32d73b892d08f4aaa3';
export const release1007InstalledRevision = 'b752d13b82250e4b239ed9b6725599c66b047b45';
export const release1008InstalledRevision = '37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28';
export const release1009InstalledRevision = 'b0a59b1017783ef6d1c476d269104786f44c1afd';
export const release1010InstalledRevision = '434d1b80e5c791fdbf1fd789387ec670185081d6';
export const release1011InstalledRevision = '983558e1268d6ef7f2847816ef6f9b9c419f8f7a';
export const release1012InstalledRevision = '031ef6ea338655068d6154f867de41a10c3f0025';
export const release1013InstalledRevision = '2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282';
export const release1014InstalledRevision = '4a61a7964925af997a764ebe4e2bb1d1b8afe981';
export const invoiceReceiptsMigration = '20261227130010_AddInvoiceCreateReceiptsPostgreSql';
const receiptsReviewSha = '98b7c1b4554e7d1d49ee3783e039b4462ef57c4eb3b711768ae11565ef437f47';
const receiptsBaselineSha = 'ff7c7e9e8b2a50fc4989c3d550442787fe5b451edfeabfb92a62ee07bf4c0436';
const receiptsCatalogSha = 'ddaa653409d39399b53b11dd940c3431b7dfd68d726a8a7e3322c8201db289c5';
const releasesAfterCorrections = new Map([
  [release1000InstalledRevision, ['1.14.1001']],
  [release1001InstalledRevision, ['1.14.1002']],
  [release1002InstalledRevision, ['1.14.1007', '1.14.1006', '1.14.1005', '1.14.1004', '1.14.1003']],
  [release1007InstalledRevision, ['1.14.1008']],
  [release1008InstalledRevision, ['1.14.1009']],
  [release1009InstalledRevision, ['1.14.1010']],
  [release1010InstalledRevision, ['1.14.1011']],
  [release1011InstalledRevision, ['1.14.1012']],
  [release1012InstalledRevision, ['1.14.1013']],
  [release1013InstalledRevision, ['1.14.1014']],
]);
export const correctionMigrations = [
  '20261226111501_AddPaymentContractCorrectionsPostgreSql',
  '20261226133001_AddInvoiceServiceChangesPostgreSql',
  '20261227010001_AddPaymentServiceCorrectionsPostgreSql',
].join('+');
const correctionsCatalogSha = '6ebfb204833a9e852a6ad60a7b5c3a771ca5e823373b9c494e3d56736adec843';
const correctionsReviewSha = 'c1d718ccf3b650f1221f7b3494049efa249aa6726dd44609628261342908feae';
export const securityCenterMigration = '20261214080905_AddSecurityCenterPostgreSql';
const securityCenterInstalledSha = 'bffca6b270a357e4d2cefa030ea3fde613b8346ca08056a998abfb9c86f2eedc';
const securityCenterBaselineSha = '747e56c98bb625e010b04cee911af19ea0ec8044d4eaf113a4637a96c5336ddc';
const securityCenterReviewSha = '4e9f0186b254a39051bee9b4cdc01fa4bba8ee0679c6d80314a8558c1c837e1e';
const caseWorkflowReviewSha = '70b67460b9d9e785eb3742a4b557b7b1ec9e57c9b1089d74c1e3a3ae4fe3fd48';
const caseWorkflowCatalogSha = '53f054ebf27e11be5734b090ebc32c46cdc8524c4352ce0fbb86f56bbc071abe';
export const caseWorkflowFirstMigration = '20261202093137_AddSignatureSnapshotAttemptIndexPostgreSql';
const andreyInstalledBaselines = new Map([
  [release1014InstalledRevision, { file: 'deployment-baseline-invoice-receipts.json', sha256: receiptsBaselineSha }],
  [andreyInstalledRevision, { file: 'deployment-baseline-andrey-installed.json', sha256: 'ef4a954f0ada717df78a0fe5d3548134e70079774fd125a02601eff97476c949' }],
  [crmFollowUpInstalledRevision, { file: 'deployment-baseline-crm-follow-up.json', sha256: 'd9a721693cc5a2defdcff74059e5a4f042a90feb55ee53c9e00cf221a569abfd' }],
  [release967InstalledRevision, { file: 'deployment-baseline-1.14.967-installed.json', sha256: '25912ec6199e778e92f7a452361eea3dd235c45db1bb80387aae25e94325b2b2' }],
  [release968InstalledRevision, { file: 'deployment-baseline-1.14.968-installed.json', sha256: '43697253461704f9a8ddf98aeb7b0ca3bf5f17c146411f663a69b8ce66c71c87' }],
  [release969InstalledRevision, { file: 'deployment-baseline-1.14.969-installed.json', sha256: '0b16536592749d5eeec2ee1a193d4d3cf93881b20fbfffbffe472c47e240775f' }],
  [release970InstalledRevision, { file: 'deployment-baseline-1.14.970-installed.json', sha256: 'a4b80e72bfc7726b1b5011e700343f2d9da904b03522f3e1ccc728f6ebee5e08' }],
  [release971InstalledRevision, { file: 'deployment-baseline-1.14.971-installed.json', sha256: 'f64caf3ce8f361cf96b45a02784ec2324f6b330c04d419d6f668edd6bb5b96db' }],
  [release976InstalledRevision, { file: 'deployment-baseline-1.14.976-installed.json', sha256: '565393b799a8b2700e247b420e641d0632d6afb57625fa8634d48ec0c20e2cf1' }],
  [audit976InstalledRevision, { file: 'deployment-baseline-1.14.976-2546aa67f-installed.json', sha256: 'e5c0311add4bf98528c81562fad581a212b948bc685c6b167d637902c2ecfe3d' }],
  [release977InstalledRevision, { file: 'deployment-baseline-1.14.977-installed.json', sha256: '98d901d2af2fa6c33024cd8d1733c2bf74e8a37ae7879c008e31630dd935e038' }],
  [release979InstalledRevision, { file: 'deployment-baseline-1.14.979-installed.json', sha256: 'cc6cb95495086b59434dcd3f5efae88b084a9369f93b2807be4f067a9c4861ec' }],
  [release980InstalledRevision, { file: 'deployment-baseline-1.14.980-installed.json', sha256: 'ee6c185ba0c2cc930a355d614cd58e75b944e2299a329c0d41c0a16c99c26049' }],
  [release981InstalledRevision, { file: 'deployment-baseline-1.14.981-installed.json', sha256: 'e390909c6bdbd74007deaf4593f8be004c0f43605fb59353a45ca82ce3502044' }],
  [release982InstalledRevision, { file: 'deployment-baseline-1.14.982-installed.json', sha256: '117c522751bc8e99d1c26cb6772da28a0d23cfc7484985059e6cdfcd2c514c55' }],
  [testSpeedInstalledRevision, { file: 'deployment-baseline-1.14.982-881005871-installed.json', sha256: '1a0606b61e36c5b10b5c28e33b477f57fc34672445db54b73765f129f335778d' }],
  [release983InstalledRevision, { file: 'deployment-baseline-1.14.983-installed.json', sha256: 'a5043f0206913f11c880dae97670fb1a2610b31118f212e291daa2d275279359' }],
  [backendSpeedInstalledRevision, { file: 'deployment-baseline-1.14.983-fe10d3ced-installed.json', sha256: '801e638be1d5330f7742983c85061925d46d10f9f8bfee26c2ef88c79b1b7cab' }],
  [deploySpeedInstalledRevision, { file: 'deployment-baseline-1.14.983-046ee33af-installed.json', sha256: '6e194ec7bbde8a70de378a8cb833500cf370287d95a9389c4d475080f3d27398' }],
  [viteInstalledRevision, { file: 'deployment-baseline-1.14.983-9b91fa9ee-installed.json', sha256: 'd85abb3a1240626b719119c02fa765b907fdcd6ec686f872868468cd177302c6' }],
  [release984InstalledRevision, { file: 'deployment-baseline-1.14.984-installed.json', sha256: 'a94e969fdee6ba3f00b8cc767aff7a87ec854dc04816f094687080d6a9819dde' }],
  [release985InstalledRevision, { file: 'deployment-baseline-1.14.985-installed.json', sha256: '4ecfd4afeb1235943c733db3bfba2b0030be3090c41b3b173739a7ba86e500e4' }],
  [release986InstalledRevision, { file: 'deployment-baseline-1.14.986-installed.json', sha256: 'a8f85b30ae05e570373653e4092a0c1848ea6fe4ff9881eb5c30ce8a094d3580' }],
  [release987InstalledRevision, { file: 'deployment-baseline-1.14.987-installed.json', sha256: 'd0777e63c5847802b8efebcd3c7bd54bf2c28a4572ce6f405a86aebf0b2ddec3' }],
  [release988InstalledRevision, { file: 'deployment-baseline-1.14.988-installed.json', sha256: 'eacb3f584c451c3c753bd86239b5cdba270f41d919b049375f59d18795240e34' }],
  [release989InstalledRevision, { file: 'deployment-baseline-1.14.989-installed.json', sha256: '314fca251b1a0e2dd901a435ac36ef7cb94d0b53f37408405435a834c45254eb' }],
  [release990InstalledRevision, { file: 'deployment-baseline-1.14.990-installed.json', sha256: '5e295dd192e79d9cde11124248dd570c1d0486a722fe8f4985a45c613c213e8e' }],
  [release991InstalledRevision, { file: 'deployment-baseline-1.14.991-installed.json', sha256: '83fe0259353185638d45df5b204153dbe932a0a48a4b294aa3e66cd536d4e7c4' }],
  [release992InstalledRevision, { file: 'deployment-baseline-1.14.992-installed.json', sha256: 'ac16cd943af214d97e0b23a6945a2d09a0a9c35ff41a723f9e2099499c375e5d' }],
  [release993InstalledRevision, { file: 'deployment-baseline-1.14.993-installed.json', sha256: 'dc61214d7d6385e90ead6870ef6e8b160d19ff2082b50c4485f2b30256e3cc2a' }],
  [release994InstalledRevision, { file: 'deployment-baseline-1.14.994-installed.json', sha256: '8fbb64a41034c65a2f8ba3cbcd4e3de1c0321b9cd25922d058146c76f04e0b29' }],
  [release995InstalledRevision, { file: 'deployment-baseline-1.14.995-installed.json', sha256: '48f18e60035ef1a9e8c09e09c4af2f5c2a349a93c8173aabb2437a8bcb21090c' }],
  [release996InstalledRevision, { file: 'deployment-baseline-1.14.996-installed.json', sha256: 'e344a822b2dfdefe05f1bb7bc2433896d70e4adef2c376156f178807c0fbf313' }],
  [release1000InstalledRevision, { file: 'deployment-baseline-1.14.1000-installed.json', sha256: '46266b72b96b354cc917c7192b8c8eaf9eb81f005dc938e9760b1aabb33c95ac' }],
  [release1001InstalledRevision, { file: 'deployment-baseline-1.14.1001-installed.json', sha256: '9d9c16ca5943cd1b42d8c56a3a834e6ce330958ef2b2e818b3329abfdc200262' }],
  [release1002InstalledRevision, { file: 'deployment-baseline-1.14.1002-installed.json', sha256: '7b904ba0e0b5cd96d8ae90c225118ffbaac1cb1f877cc5079f23e8f1de29c646' }],
  [release1007InstalledRevision, { file: 'deployment-baseline-1.14.1007-installed.json', sha256: '1d44bd7f2531bba6a0cd8e7e2a615a1fdca48a747e311062b4e357d914b6782b' }],
  [release1008InstalledRevision, { file: 'deployment-baseline-1.14.1008-installed.json', sha256: 'd01440a53fbac12dabbdbdb994a2a33d56b4f1b2372a4ac57be7e6edd093ee73' }],
  [release1009InstalledRevision, { file: 'deployment-baseline-1.14.1009-installed.json', sha256: 'd84c52e871faf7b3a3b71b283a07d4f9b44debe0a8058b7990fbe8a504920167' }],
  [release1010InstalledRevision, { file: 'deployment-baseline-1.14.1010-installed.json', sha256: 'eb174ff1a7a7deda173e074f4ca904c91af2109703d1eec0ee6d78cd44004d9f' }],
  [release1011InstalledRevision, { file: 'deployment-baseline-1.14.1011-installed.json', sha256: '19e3d7f1063dbf6f6732fd600ccc468c1cb20c9b1c4e133a36d967930ffa8b73' }],
  [release1012InstalledRevision, { file: 'deployment-baseline-1.14.1012-installed.json', sha256: 'abf04724adf491e8b304c9826f0ffd2b70a4e2d54358715544c14b46899ff4d4' }],
  [release1013InstalledRevision, { file: 'deployment-baseline-1.14.1013-installed.json', sha256: '6c48ca840942060af16bb6af999daa3d6df46851873643fed580f9bcc10b6701' }],
  [release972InstalledRevision, { file: 'deployment-baseline-1.14.972-installed.json', sha256: '7d7010addc082ccaae70d964f02a8741cacefbff7f373da794c0231933de1362' }],
]);

export function isAndreyInstalledRevision(revision) {
  return revision === release978InstalledRevision || andreyInstalledBaselines.has(revision);
}
const canonicalHash = value => sha256(canonicalBytes(value).subarray(0, -1));

export function fileHash(path) {
  const before = lstatSync(path);
  assert.ok(before.isFile() && !before.isSymbolicLink() && before.nlink === 1, 'Independent ordinary evidence file required');
  const signature = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
  const fd = openSync(path, 'r');
  const digest = createHash('sha256');
  try {
    assert.deepEqual(signature(fstatSync(fd)), signature(before));
    const block = Buffer.allocUnsafe(1024 * 1024);
    for (let length; (length = readSync(fd, block, 0, block.length, null)) !== 0;) digest.update(block.subarray(0, length));
    assert.deepEqual(signature(fstatSync(fd)), signature(before), 'Evidence changed while hashing');
  } finally { closeSync(fd); }
  assert.deepEqual(signature(lstatSync(path)), signature(before), 'Evidence path changed while hashing');
  return digest.digest('hex');
}

export function reviewedCandidate(root) {
  const path = join(root, 'scripts/deploy-roadmap-candidate-review.json');
  const raw = readFileSync(path);
  assert.equal(sha256(raw), fileHash(path), 'Reviewed candidate file changed while reading');
  const review = JSON.parse(raw.toString('utf8'));
  assert.equal(canonicalHash(review), candidateReviewSha, 'Reviewed candidate admission changed');
  return review;
}

export function reviewedActAnnual(root) {
  const path = join(root, 'scripts/deploy-act-annual-review.json');
  const raw = readFileSync(path);
  assert.equal(sha256(raw), fileHash(path), 'Reviewed annual-act file changed while reading');
  const review = JSON.parse(raw.toString('utf8'));
  assert.equal(canonicalHash(review), actAnnualReviewSha, 'Reviewed annual-act admission changed');
  assert.equal(review.schemaVersion, 1);
  assert.deepEqual(review.migrationIds, [actAnnualMigration]);
  const expectedSources = [
    'backend/PayPlanner.Api.Migrations/Migrations/20261111140000_AddActAnnualNumbering.cs',
    'backend/PayPlanner.Api.Migrations/Migrations/PostgreSql/20261111140010_AddActAnnualNumberingPostgreSql.cs',
  ];
  assert.deepEqual(Object.keys(review.migrationSourceFiles).sort(), expectedSources.sort());
  for (const source of expectedSources) {
    assert.equal(fileHash(join(root, source)), review.migrationSourceFiles[source], 'Reviewed annual-act migration source changed');
  }
  return review;
}

export function validateReviewedBaseline(baseline, root) {
  const receipts = baseline.previousRevision === release1014InstalledRevision;
  if (receipts || baseline.expectedMigration === invoiceReceiptsMigration ||
      baseline.expectedReleaseCatalogSha256 === receiptsCatalogSha) {
    assert.ok(receipts && baseline.expectedMigration === invoiceReceiptsMigration, 'Invoice receipts require installed 1.14.1014 and the exact migration');
    assert.equal(canonicalHash(baseline), receiptsBaselineSha, 'Reviewed 1.14.1014 baseline differs');
    assert.equal(baseline.expectedReleaseCatalogSha256, receiptsCatalogSha);
    assert.equal(baseline.expectedBaselineMigrationRows.length, 277);
    assert.deepEqual(baseline.expectedBaselineMigrationRows.slice(-3).map(row => row.MigrationId), correctionMigrations.split('+'));
    assert.deepEqual(baseline.expectedReleaseSeeds.map(seed => seed.version),
      ['1.15.1', '1.15.0', ...Array.from({ length: 92 }, (_, i) => '1.14.' + (1106 - i))]);
  }
  const securityCenter = baseline.previousRevision === release978InstalledRevision;
  if (securityCenter || baseline.expectedMigration === securityCenterMigration) {
    assert.ok(securityCenter && baseline.expectedMigration === securityCenterMigration,
      'Only the exact security-center migration from 1.14.978 is permitted');
    assert.equal(canonicalHash(baseline), securityCenterBaselineSha, 'Reviewed security-center baseline differs');
    const installedPath = join(root, 'scripts/deployment-baseline-1.14.978-installed.json');
    const installedBytes = readFileSync(installedPath);
    assert.equal(sha256(installedBytes), fileHash(installedPath), 'Installed 1.14.978 evidence changed while reading');
    const installed = JSON.parse(installedBytes.toString('utf8'));
    assert.equal(canonicalHash(installed), securityCenterInstalledSha, 'Installed 1.14.978 evidence differs');
    assert.deepEqual(baseline, { ...installed, expectedMigration: securityCenterMigration });
    assert.equal(baseline.expectedBaselineMigrationRows.length, 273);
    assert.deepEqual(baseline.expectedReleaseSeeds.map(seed => seed.version), ['1.14.979']);
  }
  const reviewedInstalled = andreyInstalledBaselines.get(baseline.previousRevision);
  const caseWorkflow = baseline.previousRevision === release972InstalledRevision
    && baseline.expectedMigration?.startsWith(caseWorkflowFirstMigration + '+');
  const corrections = baseline.expectedMigration === correctionMigrations;
  if (corrections) {
    assert.equal(baseline.previousRevision, release996InstalledRevision, 'Unexpected corrections source revision');
    assert.equal(baseline.expectedBaselineMigrationRows.length, 274);
    assert.equal(baseline.expectedReleaseCatalogSha256, correctionsCatalogSha);
    assert.deepEqual(baseline.expectedReleaseSeeds.map(seed => seed.version), ['1.14.1000', '1.14.999', '1.14.998', '1.14.997']);
  }
  if (reviewedInstalled && !caseWorkflow && !corrections && !receipts) {
    assert.equal(canonicalHash(baseline), reviewedInstalled.sha256, 'Reviewed installed Andrey baseline differs');
    assert.equal(baseline.expectedMigration, null, 'Installed Andrey baseline requires a release without new migrations');
    const versions = releasesAfterCorrections.get(baseline.previousRevision);
    if (versions) {
      assert.equal(baseline.expectedBaselineMigrationRows.length, 277);
      assert.deepEqual(baseline.expectedBaselineMigrationRows.slice(-3).map(row => row.MigrationId), correctionMigrations.split('+'));
      assert.deepEqual(baseline.expectedReleaseSeeds.map(seed => seed.version), versions);
    }
    return;
  }
  if (receipts || corrections || securityCenter || caseWorkflow || baseline.expectedMigration?.startsWith(unifiedFirstMigration + '+')) {
    const andrey = baseline.expectedMigration.endsWith('+' + andreyLastMigration);
    const profile = receipts ? 'invoice-receipts' : corrections ? 'corrections' : securityCenter ? 'security-center' : caseWorkflow ? 'case-workflow' : andrey ? 'andrey' : 'unified';
    const reviewPath = join(root, `scripts/deploy-${profile}-review.json`);
    const reviewBytes = readFileSync(reviewPath);
    assert.equal(sha256(reviewBytes), fileHash(reviewPath), 'Reviewed unified admission changed while reading');
    const review = JSON.parse(reviewBytes.toString('utf8'));
    const expectedReview = receipts ? receiptsReviewSha : corrections ? correctionsReviewSha : securityCenter ? securityCenterReviewSha : caseWorkflow ? caseWorkflowReviewSha : andrey ? andreyReviewSha : unifiedReviewSha;
    assert.equal(canonicalHash(review), expectedReview, 'Reviewed unified admission changed');
    assert.equal(review.schemaVersion, 1);
    assert.equal(review.migrationIds.length, receipts ? 1 : corrections ? 3 : securityCenter ? 1 : caseWorkflow ? 6 : andrey ? 39 : 37);
    assert.equal(baseline.expectedMigration, review.migrationIds.join('+'), 'Exact reviewed unified migration set required');
    assert.equal(canonicalHash(baseline), review.baselineUtf8CanonicalSha256, 'Reviewed unified baseline differs');
    const deltaPath = join(root, `scripts/deploy-${profile}-delta.json`);
    const deltaBytes = readFileSync(deltaPath);
    assert.equal(sha256(deltaBytes), fileHash(deltaPath), 'Reviewed unified schema changed while reading');
    assert.equal(sha256(Buffer.from(deltaBytes.toString('utf8').replaceAll('\r\n', '\n'))), review.schemaDeltaFileSha256,
      'Reviewed unified schema fixture changed');
    if (receipts) {
      assert.equal(review.releaseSeedsCount, 94);
      assert.equal(canonicalHash(baseline.expectedReleaseSeeds), review.releaseSeedsSha256);
      assert.deepEqual(review.migrationIds, [invoiceReceiptsMigration]);
      const change = JSON.parse(deltaBytes.toString('utf8'));
      assert.equal(change.constraints.added.length, 8);
      assert.equal(change.indexes.added.length, 1);
      assert.deepEqual(change.relations.added.filter(item => item.kind === 'r').map(item => item.name), ['InvoiceCreateReceipts']);
    }
    if (securityCenter || corrections || receipts) {
      assert.deepEqual(review.migrationIds, receipts ? [invoiceReceiptsMigration] : corrections ? correctionMigrations.split('+') : [securityCenterMigration]);
      assert.equal(review.postgresVersion, '180006');
      const delta = JSON.parse(deltaBytes.toString('utf8'));
      assert.deepEqual(delta.migrations.added.map(row => row.MigrationId), review.migrationIds);
      for (const change of Object.values(delta)) assert.deepEqual(change.removed, [], 'Only additive schema changes permitted');
      for (const id of review.migrationIds) {
        assert.ok(Object.hasOwn(review.migrationSourceFiles,
          `backend/PayPlanner.Api.Migrations/Migrations/PostgreSql/${id}.cs`));
      }
    }
    for (const [source, expected] of Object.entries(review.migrationSourceFiles)) {
      safeRelativePath(source);
      const path = join(root, source);
      const raw = readFileSync(path);
      assert.equal(sha256(raw), fileHash(path), 'Reviewed unified migration source changed while reading');
      assert.equal(sha256(Buffer.from(raw.toString('utf8').replaceAll('\r\n', '\n'))), expected,
        'Reviewed unified migration source changed: ' + source);
    }
    return;
  }

  if (baseline.expectedMigration === actAnnualMigration) {
    const review = reviewedActAnnual(root);
    assert.equal(canonicalHash(baseline), review.baselineUtf8CanonicalSha256, 'Reviewed annual-act baseline differs');
    assert.equal(baseline.previousRevision, review.previousRevision, 'Reviewed annual-act previous revision differs');
    assert.equal(baseline.expectedBaselineMigrationIdsSha256, review.baselineMigrationIdsSha256, 'Reviewed annual-act baseline history differs');
    assert.equal(baseline.expectedReleaseCatalogSha256, review.releaseCatalogSha256, 'Reviewed annual-act catalog differs');
    assert.equal(baseline.expectedReleaseSeeds.length, review.releaseSeedsCount, 'Exact reviewed annual-act release seeds required');
    assert.equal(canonicalHash(baseline.expectedReleaseSeeds), review.releaseSeedsSha256, 'Exact reviewed annual-act release seeds required');
    const path = join(root, 'scripts/deploy-act-annual-delta.json');
    const raw = readFileSync(path);
    assert.equal(sha256(raw), fileHash(path), 'Reviewed annual-act schema changed while reading');
    assert.equal(sha256(Buffer.from(raw.toString('utf8').replaceAll('\r\n', '\n'))), review.schemaDeltaFileSha256, 'Reviewed annual-act schema fixture changed');
    return;
  }

  const installed = baseline.expectedBaselineMigrations;
  if (baseline.expectedMigration === null && (installed.length >= 228 || installed.includes(actAnnualMigration))) {
    const review = reviewedActAnnual(root);
    const previous = installed.filter(id => id !== actAnnualMigration);
    assert.equal(previous.length, 227, 'Expected exact installed annual-act migration catalog');
    assert.equal(canonicalHash(previous), review.baselineMigrationIdsSha256, 'Expected exact installed annual-act migration catalog');
    assert.deepEqual(installed, [...previous, ...review.migrationIds].sort(), 'Expected exact installed annual-act migration catalog');
    assert.equal(canonicalHash(installed), baseline.expectedBaselineMigrationIdsSha256, 'Installed annual-act migration catalog pin differs');
    const rows = baseline.expectedBaselineMigrationRows;
    assert.ok(Array.isArray(rows) && rows.every(row => typeof row?.ProductVersion === 'string' && row.ProductVersion.length > 0),
      'Expected full installed annual-act migration rows');
    assert.deepEqual(rows.map(row => row.MigrationId), installed, 'Expected ordered installed annual-act migration rows');
    return;
  }

  const review = reviewedCandidate(root);
  const candidateId = review.migrationIds.join('+');
  assert.ok([null, '20261027005432_AddPaymentCreateAttempts', '20261027005432_AddPaymentCreateAttempts+20261027014154_AddPersonalChatHistory', candidateId].includes(baseline.expectedMigration), 'Only the reviewed additive migrations may be admitted');
  if (baseline.expectedMigration !== candidateId) return;
  assert.equal(baseline.previousRevision, review.previousRevision, 'Reviewed candidate previous revision differs');
  assert.equal(baseline.expectedReleaseCatalogSha256, review.releaseCatalogSha256, 'Reviewed candidate catalog differs');
  assert.ok(Array.isArray(baseline.expectedReleaseSeeds) && baseline.expectedReleaseSeeds.length === review.releaseSeedsCount, 'Exact reviewed candidate release seeds required');
  assert.equal(canonicalHash(baseline.expectedReleaseSeeds), review.releaseSeedsSha256, 'Exact reviewed candidate release seeds required');
  const path = join(root, 'scripts/deploy-roadmap-candidate-delta.json');
  const raw = readFileSync(path);
  assert.equal(sha256(raw), fileHash(path), 'Reviewed schema file changed while reading');
  // Schema JSON contains PostgreSQL int64 bounds; JSON.parse would round them.
  // Pin its exact LF-normalized bytes here; Python checks the canonical schema.
  assert.equal(sha256(Buffer.from(raw.toString('utf8').replaceAll('\r\n', '\n'))), candidateDeltaFileSha, 'Reviewed candidate schema fixture changed');
}

export function qualifiedContext(env, revision, platform = process.platform) {
  assert.match(revision ?? '', /^[a-f0-9]{40}$/);
  requireTrustedHost(env, platform);
  assert.equal(env.OUT_DIR, 'out');
  assert.equal(env.GITHUB_ACTIONS, 'true', 'Only actual GitHub Actions may qualify a deployment');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_JOB, 'deploy');
  assert.equal(env.GITHUB_SHA, revision);
  assert.equal(env.GITHUB_WORKFLOW_SHA, revision);
  for (const name of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) assert.match(env[name] ?? '', /^[1-9][0-9]*$/);
  const needs = JSON.parse(env.ARTIFACT_NEEDS_JSON ?? 'null');
  assert.ok(needs !== null && typeof needs === 'object' && !Array.isArray(needs), 'Actual mandatory producer needs are required');
  assert.deepEqual(Object.keys(needs).sort(), ['backend', 'backend-format', 'frontend']);
  assert.ok(Object.values(needs).every(job => job.result === 'success'), 'All mandatory producer gates must pass');
  const backendArtifactId = needs.backend.outputs['backend-artifact-id'];
  const frontendArtifactId = needs.frontend.outputs['frontend-artifact-id'];
  for (const id of [backendArtifactId, frontendArtifactId]) assert.match(id ?? '', /^xsenus-local-v1:[a-f0-9]{64}$/);
  assert.notEqual(backendArtifactId, frontendArtifactId);
  const backendManifestSha256 = needs.backend.outputs['manifest-sha'];
  assert.match(backendManifestSha256 ?? '', /^[a-fA-F0-9]{64}$/);
  return { schemaVersion: 1, executionKind: 'github-actions-qualified-artifacts', ciQualified: true,
    releaseSha: revision, repository: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF, job: env.GITHUB_JOB,
    workflowSha: env.GITHUB_WORKFLOW_SHA, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
    needs, backendArtifactId, frontendArtifactId, backendManifestSha256 };
}

const offsiteProfile = 'offsite-manual-20260922-v1';

// The original inventory contains nanosecond timestamps. Hash its exact bytes,
// never a JSON round-trip through JavaScript numbers.
export function validateManualTransfer(operator, history, revision, baselineRevision) {
  if (!Object.hasOwn(operator, 'historyProfile') && !Object.hasOwn(history, 'manualTransfer')) return undefined;
  assert.equal(operator.historyProfile, offsiteProfile, 'Explicit operator selection required');
  assert.equal(history.status, 'verified-complete-base-plus-two-deltas-history');
  assert.equal(history.qualifiedReleaseSha, revision);
  assert.equal(history.authorisedCandidate, revision);
  assert.equal(history.fullDiskReadbackVerifiedInClosedClient, true);
  assert.deepEqual(history.sourceHardlinkRecords, []);
  const transfer = history.manualTransfer;
  assert.equal(transfer.profile, offsiteProfile);
  assert.equal(transfer.manifestSha256, operator.historyManifestSha256);
  const original = Buffer.from(transfer.originalManifestBase64, 'base64');
  assert.equal(original.toString('base64'), transfer.originalManifestBase64);
  assert.equal(transfer.manualEntriesSha256, '4bd1b543ee0efeebb00660656d0e0b22f4a6a80dbb3d5d414c1b72cab6881654');
  assert.equal(transfer.archiveSha256, 'af4065316e53683467949f0767612594f84811c46fcc6ba0c6e2b9b403a20205');
  assert.equal(history.archiveReferences[0].sha256, transfer.archiveSha256);
  assert.equal(history.previousRecoveryReceipt.sha256, '2702b23997286c896864c652ba61750e1e4821112e06b8dc6ed021e45aaf306c');
  assert.equal(operator.expectedPreviousRevision, baselineRevision);
  const stopped = operator.stoppedArchive;
  assert.match(stopped?.directory ?? '', /^payplanner-deploy-[A-Za-z0-9]{6}$/u, 'Independent rollback archive required');
  assert.match(stopped.sha256, /^[a-f0-9]{64}$/u);
  assert.ok(history.archiveReferences.every(row => row.sha256 !== stopped.sha256), 'Rollback archive must be independent of history');
  if (baselineRevision === release991InstalledRevision) {
    assert.equal(stopped.sha256, 'fea1a5f836f7aed2f114001b48f4945fe5700ee3a2285d6dac083e13d4fd3872');
  }
  if (baselineRevision === release992InstalledRevision) {
    assert.equal(stopped.sha256, '77cf2a9fb1d8fd3b2b6e0a0fc81c785a745e309a6fd744c206adf9deaec0273a');
  }
  if (baselineRevision === release993InstalledRevision) {
    assert.equal(stopped.sha256, '44c6661b54a7b617b75f65f57be84194f326c23b9309411a9976f4ea12c91286');
  }
  if (baselineRevision === release994InstalledRevision) {
    assert.equal(stopped.sha256, '1d38cac035c145bdbcfd753f03e6dbc53dde7ebc007add3d9a7d13d5ea93e9e3');
  }
  if (baselineRevision === release995InstalledRevision) {
    assert.equal(stopped.sha256, '1288525592e488959a2c8abe236f2550055c67f66a6f3a6169c3f59e58efeb06');
  }
  if (baselineRevision === release996InstalledRevision) {
    assert.equal(stopped.sha256, '05e20747d19df432afdc48914a69f42bf4bbc27c69c41e40baf672fd8d3b26e5');
  }
  if (baselineRevision === release1001InstalledRevision) {
    assert.equal(stopped.sha256, '4b95ff2fa330387a0aa641eac44cbce82804ea21333354b3769b928f79f9dc2a', 'Wrong 1.14.1001 rollback archive');
  }
  if (baselineRevision === release1002InstalledRevision) {
    assert.equal(stopped.sha256, '9228290a4311bf8d7fa1b27ad4697d77c8b94904f08d21ba4f549c45e41984e1',
      'Wrong 1.14.1002 rollback archive');
  }
  if (baselineRevision === release1007InstalledRevision) {
    assert.equal(stopped.sha256, '9454148c40c336de94fd1c995ed0baf92e7fe19b7d85e31bafb3c4d462262a39',
      'Wrong 1.14.1007 rollback archive');
  }
  if (baselineRevision === release1008InstalledRevision) {
    assert.equal(stopped.sha256, 'a3918ee72e043669651a323a0b84555102bd557d0cf6fcd7fabbbe508fdeb820',
      'Wrong 1.14.1008 rollback archive');
  }
  if (baselineRevision === release1009InstalledRevision) {
    assert.equal(stopped.sha256, 'aadd4e7ab6c628127f2af2b3ab50abfe44f53a856c2c0138a9aaa4b6bea781ec',
      'Wrong 1.14.1009 rollback archive');
  }
  if (baselineRevision === release1010InstalledRevision) {
    assert.equal(stopped.sha256, '9474d7c3cfe5589e2778e3a74c394df696d71e80ac091af99302f90514e5e370',
      'Wrong 1.14.1010 rollback archive');
  }
  if (baselineRevision === release1011InstalledRevision) {
    assert.equal(stopped.sha256, 'ae7a3d3688a36a98f20a9df9caf541e062eaf75655a11a2fc552198bbcc726ec',
      'Wrong 1.14.1011 rollback archive');
  }
  if (baselineRevision === release1012InstalledRevision) {
    assert.equal(stopped.sha256, '3a146d89c5b0c75b51b4280311cc4e35b22f4db0ee1d5a8d48f4b850c423a2d9',
      'Wrong 1.14.1012 rollback archive');
  }
  if (baselineRevision === release1014InstalledRevision) {
    assert.equal(stopped.sha256, '3ae11029ea386d00a7b22727e54ba7533060e67377a101eff3e1b7489daf4020',
      'Wrong 1.14.1014 rollback archive');
  }
  if (baselineRevision === release1013InstalledRevision) {
    assert.equal(stopped.sha256, '84c8d1c2c5e351f2b7614e8f13dfa424adbd825389d87e4af75c252320617a84',
      'Wrong 1.14.1013 rollback archive');
  }
  if (baselineRevision === release1000InstalledRevision) {
    assert.equal(stopped.sha256, 'aff9d44afa3eb7ed53d41f5e43efdaddf07ca8bcc6dc182c95a5b077fd53a4df',
      'Wrong 1.14.1000 rollback archive');
  }
  assert.equal(sha256(original), '7b9dddf2b27f55a430e48ab0e895b74947f3863a14179280ee761b84df9beb98');
  return { profile: offsiteProfile, rollbackSha256: stopped.sha256, previousRevision: baselineRevision,
    manifestSha256: transfer.manifestSha256, releaseSha: revision };
}

export function createPlan({ root, archive, revision, operator, env = process.env, now = new Date(), platform = process.platform }) {
  const context = qualifiedContext(env, revision, platform);
  assert.equal(operator.authoriseAutomaticMainDelivery, true, 'Private operator authorisation is required');
  const unifiedBaselinePath = join(root, 'scripts/deployment-baseline-unified.json');
  const baselinePath = existsSync(unifiedBaselinePath) ? unifiedBaselinePath : join(root, 'scripts/deployment-baseline-current.json');
  const andreyBaselinePath = join(root, 'scripts/deployment-baseline-andrey.json');
  const candidateCatalog = join(root, env.OUT_DIR || 'out', 'be', 'AppReleases', 'releases.json');
  const andrey = existsSync(andreyBaselinePath) ? JSON.parse(readFileSync(andreyBaselinePath, 'utf8')) : null;
  let baseline;
  const installed = andreyInstalledBaselines.get(operator.expectedPreviousRevision);
  if (operator.expectedPreviousRevision === release978InstalledRevision) {
    // Never fall back to the installed-only evidence: 1.14.979 needs its migration.
    baseline = JSON.parse(readFileSync(join(root, 'scripts/deployment-baseline-security-center.json'), 'utf8'));
    assert.equal(baseline.previousRevision, operator.expectedPreviousRevision, 'Reviewed installed revision differs');
  } else if (operator.expectedPreviousRevision === release996InstalledRevision
      && existsSync(candidateCatalog) && fileHash(candidateCatalog) === correctionsCatalogSha) {
    baseline = JSON.parse(readFileSync(join(root, 'scripts/deployment-baseline-corrections.json'), 'utf8'));
    assert.equal(baseline.previousRevision, operator.expectedPreviousRevision, 'Reviewed installed revision differs');
    assert.equal(baseline.expectedMigration, correctionMigrations, 'Exact corrections migration set required');
  } else if (installed) {
    const useWorkflow = operator.expectedPreviousRevision === release972InstalledRevision
      && existsSync(candidateCatalog) && fileHash(candidateCatalog) === caseWorkflowCatalogSha;
    const path = join(root, 'scripts', useWorkflow ? 'deployment-baseline-case-workflow.json' : installed.file);
    baseline = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(baseline.previousRevision, operator.expectedPreviousRevision, 'Reviewed installed revision differs');
  } else {
    baseline = andrey && existsSync(candidateCatalog) && fileHash(candidateCatalog) === andrey.expectedReleaseCatalogSha256
      ? andrey : JSON.parse(readFileSync(baselinePath, 'utf8'));
    if (operator.expectedPreviousRevision !== undefined) {
      assert.equal(baseline.previousRevision, operator.expectedPreviousRevision, 'No reviewed baseline for the requested source revision');
    }
  }
  assert.equal(baseline.expectedProtectedTables.length, 16);
  assert.equal(baseline.expectedAddedProtectedTables.length, 0);
  validateReviewedBaseline(baseline, root);
  const packageRoot = join(root, env.OUT_DIR || 'out');
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'deployment-manifest.json'), 'utf8'));
  assert.equal(manifest.revision, revision);
  const backendPackageFiles = {}, frontendRawFiles = {};
  const seen = new Set();
  for (const file of manifest.files) {
    safeRelativePath(file.path);
    assert.ok(!seen.has(file.path.toLowerCase()), 'Duplicate qualified package path');
    seen.add(file.path.toLowerCase());
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
    assert.equal(fileHash(join(packageRoot, file.path)), file.sha256, 'Qualified package changed after preparation');
    if (file.path.startsWith('be/')) backendPackageFiles[file.path.slice(3)] = file.sha256;
    else {
      assert.ok(file.path.startsWith('fe/'));
      if (file.path !== 'fe/deploy-revision.txt') frontendRawFiles[file.path.slice(3)] = file.sha256;
    }
  }
  const activeReleaseJsonSha256 = backendPackageFiles['AppReleases/releases.json'];
  assert.equal(activeReleaseJsonSha256, baseline.expectedReleaseCatalogSha256, 'Review all release catalog changes before delivery');
  const qualification = { ...context, backendPackageFiles, frontendRawFiles, activeReleaseJsonSha256,
    expectedReleaseSeeds: baseline.expectedReleaseSeeds };
  const qualificationRaw = Buffer.from(JSON.stringify(qualification, null, 2) + '\n');
  const historyRaw = readFileSync(operator.historyReceiptPath);
  assert.equal(sha256(historyRaw), operator.historyReceiptSha256, 'Accepted history receipt changed');
  const historyManifestRaw = readFileSync(operator.historyManifestPath);
  assert.equal(sha256(historyManifestRaw), operator.historyManifestSha256, 'Accepted history manifest changed');
  const history = JSON.parse(historyRaw);
  assert.ok(history.schemaVersion === 2 && history.rootAccepted === true && history.verifiedOutsideVps === true);
  assert.equal(history.currentManifestSha256, operator.historyManifestSha256);
  const historyTransfer = validateManualTransfer(operator, history, revision, baseline.previousRevision);
  const incremental = history.status === 'verified-complete-base-plus-two-deltas-history';
  assert.equal(history.archiveReferences.length, incremental ? 3 : 2, 'Wrong recovery archive count');
  if (incremental) {
    assert.equal(history.qualifiedReleaseSha, revision);
    assert.equal(history.authorisedCandidate, revision);
    const previousRaw = readFileSync(history.previousRecoveryReceipt.path);
    assert.equal(sha256(previousRaw), history.previousRecoveryReceipt.sha256, 'Previous recovery receipt changed');
    const previous = JSON.parse(previousRaw);
    assert.ok(previous.schemaVersion === 2 && previous.rootAccepted === true && previous.verifiedOutsideVps === true);
    assert.equal(previous.fullDiskReadbackVerifiedInClosedClient, true);
    assert.equal(previous.currentManifestSha256, history.previousManifestSha256);
    assert.equal(previous.baseManifestSha256, history.baseManifestSha256);
    assert.equal(previous.coverageSha256, history.previousCoverageSha256);
    assert.deepEqual(previous.archiveReferences, history.archiveReferences.slice(0, 2), 'Previous archives differ');
    if (Object.hasOwn(history, 'retainedDeltaCoverage')) {
      assert.ok(historyTransfer, 'Retained schedule requires the explicit manual transfer proof');
      const retained = Object.keys(history.retainedDeltaCoverage).sort();
      assert.equal(sha256(Buffer.from(JSON.stringify(retained) + '\n')), 'c266ec05a031f3523ac25629b3b498de03acbe17d2244c2706461d35867437e8');
      for (const name of retained) {
        assert.equal(history.retainedDeltaCoverage[name], 1);
        assert.equal(previous.coverage[name], 1);
        assert.equal(Object.hasOwn(history.coverage, name), false);
      }
    }
    for (const [name, index] of Object.entries(history.coverage)) {
      if (index !== 2) assert.equal(previous.coverage[name], index, 'Reused history coverage differs');
    }
  }
  // The retained recovery archives are checked for availability and exact bytes
  // before stopping the service. This is recovery evidence, not an application test.
  for (const reference of history.archiveReferences) {
    assert.equal(lstatSync(reference.path).size, reference.bytes, 'Recovery archive size differs');
    assert.equal(fileHash(reference.path), reference.sha256, 'Recovery archive content differs');
  }
  const backupUtc = now.toISOString().slice(0, 19).replaceAll(/[-:]/g, '') + 'Z';
  const plan = { ...baseline, ...(historyTransfer ? { historyTransfer } : {}), rootAccepted: true, runAuthorised: true, phase: 'backup',
    status: 'ROOT_ADOPTED_FINAL_DELIVERY', quietWindowAccepted: true,
    releaseSha: revision, backupUtc,
    archive: { sha256: fileHash(archive), bytes: lstatSync(archive).size },
    expectedApiSha256: backendPackageFiles['PayPlanner.Api.dll'],
    expectedMigrationsSha256: backendPackageFiles['PayPlanner.Api.Migrations.dll'],
    expectedFrontendRawFileCount: Object.keys(frontendRawFiles).length,
    installerSha256: fileHash(join(root, 'scripts/deploy-vps.sh')),
    databaseProofSha256: fileHash(join(root, 'scripts/deploy-db-proof.py')),
    historyProofSha256: fileHash(join(root, 'scripts/deploy-history-source-proof.py')),
    stoppedProofSha256: fileHash(join(root, 'scripts/deploy-stopped-source-proof.py')),
    rollbackAfterStartup: 'halt-for-manual-review',
    qualificationReceipt: { serverRelativePath: 'ci-qualification.json', sha256: sha256(qualificationRaw) },
    historyManifest: { serverRelativePath: 'history-manifest.json', sha256: sha256(historyManifestRaw) },
    offsiteHistoryReceipt: { serverRelativePath: 'history-offsite-verified.json', sha256: sha256(historyRaw) },
    offsiteReceipt: null };
  return { plan, qualificationRaw, historyRaw, historyManifestRaw };
}
