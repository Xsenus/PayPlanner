"""Exercise the installer's exact admission body without invoking its shell phases."""
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import unittest


class DeliveryAdmissionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='pp-ci-admission-fixture-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.scripts = Path(__file__).parent
        self.sources = ['deploy-vps.sh', 'deploy-db-proof.py', 'deploy-history-source-proof.py', 'deploy-stopped-source-proof.py', 'deploy-roadmap-candidate-review.json', 'deploy-roadmap-candidate-delta.json', 'deploy-act-annual-review.json', 'deploy-act-annual-delta.json', 'deploy-unified-review.json', 'deploy-unified-delta.json', 'deploy-andrey-review.json', 'deploy-andrey-delta.json', 'deploy-case-workflow-review.json', 'deploy-case-workflow-delta.json']
        for name in self.sources:
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        source = (self.scripts/'deploy-vps.sh').read_text()
        self.body = re.search(r'CONFIG_VALUES=.*?<<\'PY\'\n(.*?)\nPY', source, re.S).group(1)
        self.revision = 'a'*40
        self.history_manifest = dict(schemaVersion=1, root='/opt/payplanner/shared/backups',
                                     entries=[dict(path='.', kind='directory'), dict(path='fixture.backup', kind='file')])
        coverage = {'.': 1, 'fixture.backup': 0}
        coverage_raw = (json.dumps(coverage, ensure_ascii=True, sort_keys=True, separators=(',', ':'))+'\n').encode()
        self.history = dict(schemaVersion=2, rootAccepted=True, verifiedOutsideVps=True,
            historyRoot='/opt/payplanner/shared/backups', currentManifestSha256=self.write('history-manifest.json', self.history_manifest),
            sourceBeforeAfterExact=True, allCurrentEntriesCovered=True, allFileHashesMatched=True, allEntryMetadataMatched=True,
            fullDiskReadbackVerifiedInClosedClient=True, retainedForRecovery=True, previousRecoveryPointRetained=True,
            nativeDeltaTarExitCode=0, nativeDeltaTarAclXattrFlags=True, localEvidenceIsCI=False,
            archiveReferences=[dict(sha256='1'*64, bytes=1), dict(sha256='2'*64, bytes=1)],
            sourceEntryCount=2, sourceFileCount=1, coverage=coverage, coverageSha256=hashlib.sha256(coverage_raw).hexdigest())
        self.q = dict(schemaVersion=1, executionKind='github-actions-qualified-artifacts', ciQualified=True,
            releaseSha=self.revision, repository='Xsenus/PayPlanner', ref='refs/heads/main', job='deploy', workflowSha=self.revision,
            runId='123', runAttempt='1', backendArtifactId='xsenus-local-v1:'+'b'*64,
            frontendArtifactId='xsenus-local-v1:'+'c'*64, backendManifestSha256='d'*64,
            needs={'frontend': dict(result='success', outputs={'frontend-artifact-id': 'xsenus-local-v1:'+'c'*64}),
                   'backend-format': dict(result='success', outputs={}),
                   'backend': dict(result='success', outputs={'backend-artifact-id': 'xsenus-local-v1:'+'b'*64, 'manifest-sha': 'd'*64})},
            backendPackageFiles={'PayPlanner.Api.dll': 'e'*64},
            frontendRawFiles={n: 'f'*64 for n in ['index.html', 'payplanner-app-cache.js', 'payplanner-push-worker.js', 'payplanner-worker.js']},
            expectedReleaseSeeds=[])
        self.plan = json.loads((self.scripts/'deployment-baseline.json').read_text(encoding='utf-8'))
        self.plan.update(expectedMigration=None, expectedReleaseSeeds=[])
        self.plan.update(rootAccepted=True, runAuthorised=True, phase='backup', status='ROOT_ADOPTED_FINAL_DELIVERY',
            quietWindowAccepted=True, releaseSha=self.revision, backupUtc='20261026T120000Z', archive=dict(sha256='e'*64, bytes=1),
            expectedApiSha256='e'*64, expectedMigrationsSha256='f'*64, expectedFrontendRawFileCount=4,
            installerSha256=self.digest(self.root/'deploy-vps.sh'), databaseProofSha256=self.digest(self.root/'deploy-db-proof.py'),
            historyProofSha256=self.digest(self.root/'deploy-history-source-proof.py'), stoppedProofSha256=self.digest(self.root/'deploy-stopped-source-proof.py'),
            rollbackAfterStartup='halt-for-manual-review',
            historyManifest=dict(serverRelativePath='history-manifest.json', sha256=self.write('history-manifest.json', self.history_manifest)),
            offsiteReceipt=None)

    def digest(self, path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def write(self, name, value):
        path = self.root/name
        path.write_text(json.dumps(value, indent=2)+'\n', encoding='utf-8')
        return self.digest(path)

    def admission(self, expected=0):
        self.plan['offsiteHistoryReceipt'] = dict(serverRelativePath='history-offsite-verified.json', sha256=self.write('history-offsite-verified.json', self.history))
        self.plan['qualificationReceipt'] = dict(serverRelativePath='ci-qualification.json', sha256=self.write('ci-qualification.json', self.q))
        digest = self.write('installer-plan.json', self.plan)
        result = subprocess.run([sys.executable, '-B', '-', str(self.root/'installer-plan.json'), digest,
            str(self.root/'deploy-vps.sh'), str(self.root/'deploy-db-proof.py'), str(self.root/'deploy-history-source-proof.py'), 'backup'],
            input=self.body, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, expected, result.stderr)
        return result

    def test_actual_admission_body_accepts_a_complete_synthetic_ci_delivery(self):
        values = self.admission().stdout
        self.assertTrue(values.startswith(self.revision+'|'))
        self.check_snapshot_profile(values, '0')

    def check_snapshot_profile(self, values, expected):
        source = (self.scripts/'deploy-vps.sh').read_text(encoding='utf-8')
        config = source[source.index("IFS='|' read -r REV OLD"):source.index('SERVICE=payplanner.service')]
        snapshots = source[source.index('db_proof() {'):source.index('same_db() {')]
        harness = r'''
DB_PROOF=fixture
PLAN=fixture-plan
python3() {
  if [[ "$1" == "$DB_PROOF" ]]; then
    printf '%s|%s\n' "$PAYPLANNER_DEPLOY_SOURCE_REVISION" "$PAYPLANNER_DEPLOY_CORRECTIONS"
  fi
}
db_proof "$BACKUP/database-before.json"
db_proof "$BACKUP/database-started.json"
'''
        bash = 'C:/Program Files/Git/bin/bash.exe' if os.name == 'nt' else 'bash'
        env = {**os.environ, 'CONFIG_VALUES': values.strip(), 'BACKUP': self.root.as_posix(),
               'PAYPLANNER_DEPLOY_CORRECTIONS': 'untrusted'}
        result = subprocess.run([bash, '-euc', config+snapshots+harness], env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        for phase in ('before', 'started'):
            summary = self.root/f'database-{phase}.json.summary.private.json'
            self.assertEqual(summary.read_text().strip(), self.plan['previousRevision']+'|'+expected)

    def test_transfer_cannot_be_inferred_from_a_receipt_or_plan_alone(self):
        self.assertTrue(self.admission().stdout.rstrip().endswith('|legacy'))
        self.history['manualTransfer'] = {'profile': 'offsite-manual-20260922-v1'}
        self.admission(1)
        self.plan['historyTransfer'] = self.history.pop('manualTransfer')
        self.admission(1)
        self.history['manualTransfer'] = self.plan['historyTransfer']
        self.admission(1)

    def incremental_history_fixture(self):
        self.history_manifest['entries'].append(dict(path='new.backup', kind='file'))
        self.history['currentManifestSha256'] = self.write('history-manifest.json', self.history_manifest)
        self.plan['historyManifest']['sha256'] = self.history['currentManifestSha256']
        refs = [dict(sha256=str(i)*64, bytes=i, entryCount=i) for i in (1, 2, 3)]
        coverage = {'.': 2, 'fixture.backup': 0, 'new.backup': 1}
        self.history.update(status='verified-complete-base-plus-two-deltas-history', sourceFileCount=2,
            qualifiedReleaseSha=self.revision, authorisedCandidate=self.revision,
            previousRecoveryReceipt=dict(sha256='a'*64), baseManifestSha256='b'*64,
            previousManifestSha256='c'*64, previousCoverageSha256='d'*64,
            archives=refs, archiveReferences=refs, sourceEntryCount=3, coverage=coverage,
            coverageSha256=hashlib.sha256((json.dumps(coverage, sort_keys=True, separators=(',', ':'))+'\n').encode()).hexdigest())
        return refs

    def test_incremental_admission_binds_release_prior_receipt_and_all_three_archives(self):
        refs = self.incremental_history_fixture()
        self.admission()
        for field, value in [('status', ''), ('archiveReferences', refs[:2]), ('previousCoverageSha256', ''),
                             ('qualifiedReleaseSha', 'b'*40), ('archives', refs[::-1]),
                             ('archiveReferences', refs[:2]+refs[:1])]:
            with self.subTest(field=field):
                before = self.history[field]
                self.history[field] = value
                self.admission(1)
                self.history[field] = before

    def exercise_backup_checkpoint(self, failure, phase='backup'):
        source = (self.scripts/'deploy-vps.sh').read_text(encoding='utf-8')
        start = source.index('measure_backup_size() {')
        measure = source[start:source.index('old_restart_if_safe() {', start)]
        start = source.index('on_failure() {')
        end = source.index('CHECKPOINT=stopped-baseline', start)
        fixture = self.root/f'checkpoint-{failure}'
        fixture.mkdir()
        (fixture/'package.tar.gz').write_bytes(b'synthetic package')
        if phase == 'abort':
            (fixture/'backup').mkdir()
        env = {**os.environ, 'TEST_ROOT': fixture.as_posix(), 'TEST_PYTHON': Path(sys.executable).as_posix(),
               'PHASE': phase, 'SYNTHETIC_FAILURE': failure}
        harness = r'''
set -Eeuo pipefail
STOPPED=false
SWITCHED=false
STARTUP_ATTEMPTED=false
VALIDATION_MARKER_CREATED=false
CHECKPOINT=phase-entry
BACKUP="$TEST_ROOT/backup"
STAGE="$TEST_ROOT/stage"
ARCHIVE="$TEST_ROOT/package.tar.gz"
PLAN="$TEST_ROOT/installer-plan.json"
HERE="$TEST_ROOT"
SELF="$TEST_ROOT/deploy-vps.sh"
DB_PROOF="$TEST_ROOT/deploy-db-proof.py"
HISTORY_PROOF="$TEST_ROOT/deploy-history-source-proof.py"
STOPPED_PROOF="$TEST_ROOT/deploy-stopped-source-proof.py"
BE="$TEST_ROOT/app"
FE="$TEST_ROOT/web"
PUBLIC="$TEST_ROOT/public"
SHARED="$TEST_ROOT/shared"
HISTORY="$SHARED/backups"
OLD='synthetic-only'
CORRECTIONS=0
OLD_API_SHA='test-hash'
OLD_MIGRATIONS_SHA='test-hash'
SERVICE='test-service'
RESERVE=3
revision_is() { :; }
file_sha() { printf '%s\n' 'test-hash'; }
systemctl() {
  case "$1" in
    is-active) return 0 ;;
    show)
      printf '%s\n' 'FragmentPath=/etc/systemd/system/payplanner.service' 'DropInPaths=' 'EnvironmentFiles=/opt/payplanner/shared/payplanner.env'
      ;;
    stop) printf '%s\n' 'SYNTHETIC: service stopped' ;;
    *) return 104 ;;
  esac
}
service_inactive() {
  if [[ "$SYNTHETIC_FAILURE" == abort-while-active ]]; then return 47; fi
}
package_check() {
  if [[ "$SYNTHETIC_FAILURE" == bad-package ]]; then return 43; fi
  printf '%s\n' 'digest sums 356'
}
prepare_stage() {
  if [[ "$SYNTHETIC_FAILURE" == bad-stage ]]; then return 44; fi
  python3 -c 'from pathlib import Path; import sys; Path(sys.argv[1]).mkdir(mode=0o700)' "$STAGE"
}
verify_stage() {
  if [[ "$SYNTHETIC_FAILURE" == changed-stage ]]; then return 48; fi
}
sha256sum() { [[ "$1" == --check && "$4" == SHA256SUMS ]]; }
history_check() {
  if [[ "$SYNTHETIC_FAILURE" == active-history && "$1" == */history-active.private.json ]]; then return 45; fi
  if [[ "$SYNTHETIC_FAILURE" == stopped-history && "$1" == */history-stopped.private.json ]]; then return 46; fi
  printf 'proof' > "$1"
}
preserved_tree() { :; }
db_proof() {
  printf 'database' > "$1"
  if [[ "$SYNTHETIC_FAILURE" == missing-summary ]]; then return 0; fi
  printf 'summary' > "$1.summary.private.json"
  if [[ "$SYNTHETIC_FAILURE" == empty-summary ]]; then : > "$1.summary.private.json"; fi
}
space_at_least() {
  if [[ "$CHECKPOINT" == active-disk-reserve ]]; then
    [[ "$1" == "$((3 + 1420 + (200 - 100) * 1024 + 2 * 356 + 3 * (8 + 7) + 2 * 5 + 33554432))" ]] || return 105
    if [[ "$SYNTHETIC_FAILURE" == low-disk ]]; then return 49; fi
  fi
}
cp() { :; }
python3() { "$TEST_PYTHON" "$@"; }
mkdir() {
  [[ "$#" -eq 3 && "$1" == -m && "$2" == 700 && "$3" == "$BACKUP" ]] || return 104
  python3 -c 'from pathlib import Path; import sys; Path(sys.argv[1]).mkdir(mode=0o700)' "$3"
}
sudo() { [[ "$*" == *pg_database_size* ]] && printf '1420\n'; }
du() {
  if [[ "$#" == 2 && "$2" == "$HISTORY" ]]; then printf '100\n'; else printf '200\n'; fi
}
rsync() { return 104; }
tar() { return 104; }
old_restart_if_safe() { printf '%s %s\n' 'SYNTHETIC: guarded restart' "$1"; }
'''
        script = fixture/'exercise.sh'
        script.write_text(harness+measure+source[start:end], encoding='utf-8', newline='\n')
        bash = 'C:/Program Files/Git/bin/bash.exe' if os.name == 'nt' else 'bash'
        return subprocess.run([bash, script.as_posix()], env=env, capture_output=True, encoding='utf-8', errors='replace', timeout=15)

    def test_reports_failed_check_before_stopping_without_exposing_the_command(self):
        for failure, checkpoint, code in [('bad-package', 'archive-integrity', 43),
                                          ('bad-stage', 'prepare-stage', 44),
                                          ('changed-stage', 'stage-before-stop', 48),
                                          ('low-disk', 'active-disk-reserve', 49),
                                          ('missing-summary', 'active-disk-reserve', 1),
                                          ('empty-summary', 'active-disk-reserve', 1),
                                          ('active-history', 'active-history-proof', 45)]:
            with self.subTest(failure=failure):
                result = self.exercise_backup_checkpoint(failure)
                self.assertEqual(result.returncode, code, result.stderr)
                self.assertRegex(result.stderr, fr'phase=backup check={checkpoint} line=[1-9]\d* exit={code} service_marked_stopped=false switch_attempted=false startup_attempted=false')
                self.assertNotIn('SYNTHETIC:', result.stdout)
                self.assertNotIn(str(self.root), result.stderr)
                self.assertNotIn('private.json', result.stderr)

    def test_disk_space_check_rejects_unavailable_or_invalid_measurements(self):
        source = (self.scripts/'deploy-vps.sh').read_text(encoding='utf-8')
        check = source[source.index('space_at_least() {'):source.index('file_sha() {')]
        bash = 'C:/Program Files/Git/bin/bash.exe' if os.name == 'nt' else 'bash'
        for value, status, allowed in [(' 100 ', 0, True), ('101', 0, True), ('99', 0, False),
                                       ('', 0, False), ('NA', 0, False), ('150', 1, False)]:
            with self.subTest(value=value, status=status):
                shell = 'set -euo pipefail\nAPP=fixture\ndf() { printf "Avail\\n%s\\n" "$FAKE_BYTES"; return "$FAKE_STATUS"; }\n'
                result = subprocess.run([bash, '-c', shell + check + '\nspace_at_least 100'],
                                        env={**os.environ, 'FAKE_BYTES': value, 'FAKE_STATUS': str(status)},
                                        capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode == 0, allowed, result.stderr)
                if value == '99':
                    self.assertIn('available_bytes=99 required_bytes=100', result.stderr)

    def test_stage_precedes_stop_and_is_pinned_again_immediately_before_switch(self):
        src = (self.scripts/'deploy-vps.sh').read_text(encoding='utf-8')
        phase = src[src.index('CHECKPOINT=archive-integrity'):]
        self.assertEqual(phase.count('prepare_stage'), 1)
        self.assertEqual(phase.count('verify_stage\n'), 2)
        self.assertEqual(phase.count('measure_backup_size\n'), 2)
        self.assertLess(phase.index('CHECKPOINT=final-install-disk-reserve'), phase.index('verify_stage discard'))
        self.assertEqual(phase.count('STAGE_PINS="$(trap - ERR; package_check)"'), 2)
        points = [phase.index(s) for s in ('prepare_stage', 'verify_stage', 'CHECKPOINT=stop-service',
                  'CHECKPOINT=offsite-receipt', 'CHECKPOINT=archive-recheck',
                  'CHECKPOINT=stage-before-switch\nverify_stage\nCHECKPOINT=application-switch', 'rsync -a --checksum --delete "$STAGE/be/')]
        self.assertEqual(points, sorted(points))

    @unittest.skipUnless(os.name == 'posix', 'Native POSIX file permissions in the mandatory Linux delivery gate')
    def test_real_staging_refuses_changed_inventory_metadata_or_hashes(self):
        source = (self.scripts/'deploy-vps.sh').read_text(encoding='utf-8')
        stage = self.root/'staging'/'candidate'
        archive = self.root/'candidate.tar.gz'
        files = {'be/PayPlanner.Api.dll': b'next', 'be/PayPlanner.Api.Migrations.dll': b'schema',
                 'be/AppReleases/releases.json': b'[]', 'fe/index.html': b'html',
                 'fe/deploy-revision.txt': (self.revision+'\n').encode()}
        sha = lambda data: hashlib.sha256(data).hexdigest()
        manifest = dict(revision=self.revision, files=[dict(path=n, bytes=len(v), sha256=sha(v)) for n,v in files.items()])
        qualification = dict(backendPackageFiles={n[3:]: sha(v) for n,v in files.items() if n.startswith('be/')},
                             frontendRawFiles={'index.html': sha(b'html')}, activeReleaseJsonSha256=sha(b'[]'))
        self.write('fixture-qualification.json', qualification)
        files['deployment-manifest.json'] = json.dumps(manifest).encode()
        files['SHA256SUMS'] = ''.join(f'{sha(v)}  {n}\n' for n,v in files.items()).encode()
        with tarfile.open(archive, 'w:gz') as tar:
            for name,data in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
        plan = dict(archive=dict(sha256=sha(archive.read_bytes()), bytes=archive.stat().st_size),
                    qualificationReceipt=dict(serverRelativePath='fixture-qualification.json'),
                    expectedFrontendRawFileCount=1, expectedApiSha256=sha(b'next'), expectedMigrationsSha256=sha(b'schema'))
        self.write('fixture-plan.json', plan)
        functions = source[source.index('package_check() {'):source.index('installed_check() {')]
        def run(command, ok):
            result = subprocess.run(['bash', '-ec', 'set -uo pipefail\numask 077\n'+functions+
                '\nSTAGE_PINS="$(package_check)"\n'+command], env={**os.environ, 'HERE': str(self.root),
                'ARCHIVE': str(archive), 'PLAN': str(self.root/'fixture-plan.json'), 'REV': self.revision,
                'STAGE': str(stage), 'ARCHIVE_SHA': plan['archive']['sha256'], 'RESERVE': '1'},
                capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode == 0, ok, result.stderr)
            return result
        run('prepare_stage; verify_stage; (cd "$STAGE" && sha256sum --check --strict --quiet SHA256SUMS)', True)
        run('prepare_stage', False)
        for name in ('deployment-manifest.json', 'SHA256SUMS', 'be/PayPlanner.Api.dll'):
            path = stage/name
            path.write_bytes(b'xxxx')
            run('verify_stage', False)
            path.write_bytes(files[name])
        extra = stage/'fe/extra'
        for create in (lambda: extra.write_bytes(b'extra'), lambda: extra.symlink_to(stage/'fe/index.html'),
                       lambda: os.link(stage/'fe/index.html', extra), lambda: os.mkfifo(extra)):
            create()
            run('verify_stage', False)
            extra.unlink()
        extra.mkdir()
        run('verify_stage', False)
        extra.rmdir()
        stage.chmod(0o770)
        run('verify_stage', False)
        stage.chmod(0o700)
        run('verify_stage', True)

        # Exercise the actual receipt check, last recheck and failure handler.
        # No live switch or system service can be invoked in this fixture.
        backup = self.root/'backup'
        backup.mkdir()
        for name in ('BACKUP-SHA256SUMS', 'database-before.json', 'preserved-before.private.json'):
            (backup/name).write_bytes(b'original')
        history_hash = self.write('history-fixture.json', {'currentManifestSha256': '1'*64})
        receipt = dict(rootAccepted=True, verifiedOutsideVps=True, releaseSha=self.revision,
                       backupServerPath=str(backup), backupManifestSha256=sha(b'original'),
                       allListedFilesCopied=True, allCopiedHashesMatched=True, offsitePgRestoreListExitCode=0,
                       offsitePgRestoreListSha256='2'*64, retainedForRecovery=True, localEvidenceIsCI=False,
                       historyVerifiedOutsideVps=True, historyManifestSha256='1'*64,
                       historyReceiptSchemaVersion=2, offsiteHistoryReceiptSha256=history_hash)
        plan.update(releaseSha=self.revision, historyManifest={'sha256': '1'*64},
                    offsiteReceipt=dict(serverRelativePath='receipt.json', sha256=self.write('receipt.json', receipt)),
                    offsiteHistoryReceipt=dict(serverRelativePath='history-fixture.json', sha256=history_hash))
        self.write('fixture-plan.json', plan)
        rollback = source[source.index('wait_for_local_api() {'):source.index('if [[ "$PHASE" == backup ]]; then\n  CHECKPOINT=installed-revision')]
        install = source[source.index('CHECKPOINT=offsite-receipt'):source.index('chown -R payplanner:payplanner "$BE"')]
        stubs = r'''
set -E
PHASE=install
STOPPED=true
SWITCHED=false
STARTUP_ATTEMPTED=false
NORMAL_RUNTIME_ATTEMPTED=false
VALIDATION_MARKER_CREATED=false
BACKUP="$HERE/backup"
SERVICE=test-only
OLD=old
BE="$HERE/old"
FE="$HERE/web"
PUBLIC="$HERE/public"
OLD_API_SHA=api
OLD_MIGRATIONS_SHA=migrations
history_check() { :; }
space_at_least() { :; }
service_inactive() { :; }
revision_is() { [[ "$1" == old ]]; }
file_sha() { if [[ "$1" == *Migrations* ]]; then echo migrations; else echo api; fi; }
db_proof() { :; }
same_db() { [[ "$DRIFT" != database ]]; }
preserved_tree() { printf '%s' "$DRIFT" > "$1"; }
rsync() { echo 'UNSAFE SWITCH'; return 105; }
systemctl() { echo "mock $1"; }
curl() { echo 'mock health'; printf '{"status":"ok"}' > "$body"; : > "$headers"; }
'''
        api = stage/'be/PayPlanner.Api.dll'
        api.write_bytes(b'changed after receipt')
        for drift in ('original', 'database', 'configuration'):
            result = run(rollback+stubs+f'\nDRIFT={drift}\n'+install, False)
            self.assertIn('check=stage-before-switch', result.stderr)
            self.assertIn('switch_attempted=false', result.stderr)
            self.assertNotIn('UNSAFE SWITCH', result.stdout)
            self.assertEqual(result.stdout.splitlines(), ['mock start', 'mock health', 'mock is-active']
                             if drift == 'original' else [])
        run('verify_stage discard', False)
        self.assertTrue(api.exists())
        api.write_bytes(files['be/PayPlanner.Api.dll'])
        run('verify_stage discard', True)
        self.assertFalse(stage.exists())
        self.assertEqual((backup/'database-before.json').read_bytes(), b'original')

    def test_reports_failed_stopped_proof_and_preserves_guarded_restart(self):
        result = self.exercise_backup_checkpoint('stopped-history')
        self.assertEqual(result.returncode, 46, result.stderr)
        self.assertRegex(result.stderr, r'phase=backup check=stopped-history-proof line=[1-9]\d* exit=46 service_marked_stopped=true switch_attempted=false startup_attempted=false')
        self.assertEqual(result.stdout.splitlines(), ['SYNTHETIC: service stopped', 'SYNTHETIC: guarded restart aborted'])

    def test_distinguishes_rejected_abort_from_failed_backup(self):
        result = self.exercise_backup_checkpoint('abort-while-active', phase='abort')
        self.assertEqual(result.returncode, 47, result.stderr)
        self.assertRegex(result.stderr, r'phase=abort check=service-inactive line=[1-9]\d* exit=47 service_marked_stopped=false switch_attempted=false startup_attempted=false')
        self.assertEqual(result.stdout, '')

    def use_payment_reconciliation_baseline(self, filename='deployment-baseline-act-annual.json'):
        baseline = json.loads((self.scripts/filename).read_text(encoding='utf-8'))
        self.plan.update(baseline)
        self.q['expectedReleaseSeeds'] = copy.deepcopy(baseline['expectedReleaseSeeds'])
        self.q['activeReleaseJsonSha256'] = baseline['expectedReleaseCatalogSha256']
        self.q['backendPackageFiles']['AppReleases/releases.json'] = baseline['expectedReleaseCatalogSha256']

    def test_admits_the_reviewed_current_baseline_with_exact_release_catalog(self):
        for filename, versions in [('deployment-baseline-act-annual.json', range(943, 914, -1)),
                                   ('deployment-baseline-current.json', range(952, 948, -1))]:
            with self.subTest(filename=filename):
                self.use_payment_reconciliation_baseline(filename)
                self.assertEqual([seed['version'] for seed in self.plan['expectedReleaseSeeds']], [f'1.14.{version}' for version in versions])
                self.assertTrue(all(seed['isActive'] for seed in self.plan['expectedReleaseSeeds']))
                self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+self.plan['previousRevision']+'|'))
                self.q['backendPackageFiles']['AppReleases/releases.json'] = 'c'*64
                self.assertIn('Qualified candidate catalog binding differs', self.admission(1).stderr)

    def test_unified_delivery_requires_reviewed_migrations_and_exact_source_baseline(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-unified.json')
        original = copy.deepcopy(self.plan)
        self.assertEqual(len(original['expectedMigration'].split('+')), 37)
        self.assertEqual(len(original['expectedBaselineMigrations']), 228)
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+original['previousRevision']+'|'))
        for field, value in [
            ('expectedMigration', original['expectedMigration'].rsplit('+', 1)[0]),
            ('expectedReleaseSeeds', original['expectedReleaseSeeds'][1:]),
            ('expectedPreviousMigrationsSha256', '6' * 64),
        ]:
            with self.subTest(field=field):
                self.plan = copy.deepcopy(original)
                self.plan[field] = value
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        delta_path = self.root/'deploy-unified-delta.json'
        delta = json.loads(delta_path.read_text(encoding='utf-8'))
        delta['migrations']['added'].pop()
        delta_path.write_text(json.dumps(delta), encoding='utf-8')
        self.assertIn('Reviewed unified schema fixture changed', self.admission(1).stderr)

    def test_installed_crm_follow_up_accepts_only_the_next_reviewed_release(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-crm-follow-up.json')
        original = copy.deepcopy(self.plan)
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 267)
        seed, = original['expectedReleaseSeeds']
        self.assertEqual((seed['version'], len(seed['items'])), ('1.14.967', 2))
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+original['previousRevision']+'|'))
        self.plan['expectedReleaseSeeds'] = []
        self.assertIn('Reassess changed production baseline', self.admission(1).stderr)

    def test_installed_967_admits_only_the_exact_reviewed_968_package(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.967-installed.json')
        original = copy.deepcopy(self.plan)
        seed, = original['expectedReleaseSeeds']
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 267)
        self.assertEqual((seed['version'], len(seed['items'])), ('1.14.968', 1))
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+original['previousRevision']+'|'))
        for field in ('expectedPreviousApiSha256', 'expectedPreviousMigrationsSha256', 'expectedReleaseCatalogSha256'):
            with self.subTest(field=field):
                self.plan = {**original, field: 'b'*64}
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.q['backendPackageFiles']['AppReleases/releases.json'] = 'b'*64
        self.assertIn('Qualified candidate catalog binding differs', self.admission(1).stderr)

    def test_installed_968_admits_only_the_reviewed_969_catalog_and_seed(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.968-installed.json')
        original = copy.deepcopy(self.plan)
        seed, = original['expectedReleaseSeeds']
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 267)
        self.assertEqual(len(original['expectedProtectedTables']), 16)
        self.assertEqual((seed['version'], len(seed['items'])), ('1.14.969', 3))
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+original['previousRevision']+'|'))
        self.plan['expectedReleaseSeeds'][0]['items'].pop()
        self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.q['backendPackageFiles']['AppReleases/releases.json'] = 'b'*64
        self.assertIn('Qualified candidate catalog binding differs', self.admission(1).stderr)

    def test_installed_969_admits_only_the_reviewed_970_catalog_and_seed(self):
        self.check_installed_admits_reviewed_catalog('1.14.969', '1.14.970', 3)

    def test_installed_970_admits_only_the_reviewed_971_catalog_and_seed(self):
        self.check_installed_admits_reviewed_catalog('1.14.970', '1.14.971', 2)

    def test_installed_971_admits_only_the_reviewed_972_catalog_and_seed(self):
        self.check_installed_admits_reviewed_catalog('1.14.971', '1.14.972', 4)

    def test_installed_976_accepts_only_unchanged_schema_and_catalog(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.976-installed.json')
        self.assertEqual(len(self.plan['expectedBaselineMigrationRows']), 273)
        self.assertEqual(self.plan['expectedReleaseSeeds'], [])
        self.assertIsNone(self.plan['expectedMigration'])
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+self.plan['previousRevision']+'|'))
        original = copy.deepcopy(self.plan)
        self.plan['expectedBaselineMigrationRows'][-1]['ProductVersion'] = '0.0.1'
        self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        (self.root/'deploy-case-workflow-delta.json').write_text('{}')
        self.assertIn('Reviewed unified schema fixture changed', self.admission(1).stderr)

    def test_case_workflow_admits_only_qualified_upgrade_from_installed_972(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-case-workflow.json')
        self.assertEqual(len(self.plan['expectedMigration'].split('+')), 6)
        self.assertEqual(len(self.plan['expectedReleaseSeeds']), 4)
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+self.plan['previousRevision']+'|'))
        original = copy.deepcopy(self.plan)
        self.plan['expectedMigration'] += '+Unexpected'
        self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        (self.root/'deploy-case-workflow-delta.json').write_text('{}')
        self.assertIn('Reviewed unified schema fixture changed', self.admission(1).stderr)

    def test_installed_972_admits_only_the_reviewed_973_catalog_and_seed(self):
        self.check_installed_admits_reviewed_catalog('1.14.972', '1.14.973', 2)

    def test_audited_976_admits_only_the_reviewed_977_catalog_and_seed(self):
        self.check_installed_admits_reviewed_catalog('1.14.976-2546aa67f', '1.14.977', 8, migration_count=273)

    def test_installed_977_admits_only_the_reviewed_978_catalog_and_seed(self):
        self.check_installed_admits_reviewed_catalog('1.14.977', '1.14.978', 7, migration_count=273)

    def test_installed_979_admits_only_the_reviewed_980_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.979', '1.14.980', 7, migration_count=274)

    def test_installed_980_admits_only_the_reviewed_981_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.980', '1.14.981', 4, migration_count=274)

    def test_installed_981_admits_only_the_reviewed_982_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.981', '1.14.982', 2, migration_count=274)

    def test_installed_speed_release_admits_only_the_983_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.982-881005871', '1.14.983', 1, migration_count=274)

    def test_vite_installation_admits_only_the_984_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.983-9b91fa9ee', '1.14.984', 9, migration_count=274)

    def test_hearing_installation_admits_only_the_985_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.984', '1.14.985', 5, migration_count=274)

    def test_court_installation_admits_only_the_986_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.985', '1.14.986', 3, migration_count=274)

    def test_deadline_installation_admits_only_the_987_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.986', '1.14.987', 4, migration_count=274)

    def test_result_approval_installation_admits_only_the_988_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.987', '1.14.988', 3, migration_count=274)

    def test_recovery_installation_admits_only_the_989_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.988', '1.14.989', 3, migration_count=274)

    def test_configuration_installation_admits_only_the_990_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.989', '1.14.990', 3, migration_count=274)

    def test_court_calendar_installation_admits_only_the_991_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.990', '1.14.991', 1, migration_count=274)

    def test_calendar_filter_installation_admits_only_the_992_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.991', '1.14.992', 2, migration_count=274)

    def test_calendar_chat_installation_admits_only_the_993_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.992', '1.14.993', 4, migration_count=274)

    def test_contracts_court_installation_admits_only_the_994_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.993', '1.14.994', 4, migration_count=274)

    def test_court_automation_installation_admits_only_the_995_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.994', '1.14.995', 5, migration_count=274)

    def test_schedule_invoice_installation_admits_only_the_996_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.995', '1.14.996', 7, migration_count=274)

    def test_court_assignment_installation_admits_only_the_997_catalog_and_seed(self):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_installed_admits_reviewed_catalog('1.14.996', '1.14.997', 1, migration_count=274)

    def test_corrections_require_the_exact_996_source_three_migrations_and_four_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-corrections.json')
        original = self.plan
        self.assertEqual(original['previousRevision'], 'aa866289fec50ce9f36d1bcf1a4dcdb4428ce98d')
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 274)
        migrations = original['expectedMigration'].split('+')
        self.assertEqual(migrations, ['20261226111501_AddPaymentContractCorrectionsPostgreSql',
                                     '20261226133001_AddInvoiceServiceChangesPostgreSql',
                                     '20261227010001_AddPaymentServiceCorrectionsPostgreSql'])
        self.assertEqual([seed['version'] for seed in original['expectedReleaseSeeds']],
                         ['1.14.1000', '1.14.999', '1.14.998', '1.14.997'])
        for change in [
            dict(previousRevision='1bf2edb90dce31347de9197b9aac94444fb44c55'),
            dict(previousRevision='e85d1f22d795b78ca8c3543eb3b14410c3a75747'),
            dict(expectedMigration=None), dict(expectedMigration='+'.join(migrations[:-1])),
            dict(expectedMigration='+'.join(reversed(migrations))), dict(expectedMigration=original['expectedMigration']+'+extra'),
            dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1]),
            dict(expectedReleaseSeeds=original['expectedReleaseSeeds'][:-1]),
            dict(expectedReleaseCatalogSha256='f'*64), dict(expectedPreviousMigrationsSha256='f'*64),
        ]:
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)

    def test_corrections_admit_only_the_qualified_1000_package_with_all_reviewed_proofs(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-corrections.json')
        self.check_corrections_evidence('1', 3)

    def test_installed_1007_admits_only_1008_without_replaying_migrations_or_prior_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1007-installed.json')
        original = self.plan
        previous = json.loads((self.scripts/'deployment-baseline-1.14.1002-installed.json').read_text(encoding='utf-8'))
        self.assertEqual(original['previousRevision'], 'b752d13b82250e4b239ed9b6725599c66b047b45')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        for key in ('expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
                    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy'):
            self.assertEqual(original[key], previous[key])
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds], ['1.14.1008'])
        self.assertEqual(seeds[0]['releaseId'], '2026-12-28-payplanner-task-contract-review')
        self.assertTrue(seeds[0].get('releasedAt'))
        for change in (dict(previousRevision=previous['previousRevision']),
                       dict(expectedReleaseSeeds=[]),
                       dict(expectedReleaseSeeds=[dict(seeds[0], releasedAt=None)]),
                       dict(expectedReleaseSeeds=seeds + previous['expectedReleaseSeeds']),
                       dict(expectedMigration=original['expectedBaselineMigrations'][-1]),
                       dict(expectedReleaseCatalogSha256=previous['expectedReleaseCatalogSha256']),
                       dict(expectedPreviousApiSha256=previous['expectedPreviousApiSha256']),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1008_admits_only_1009_without_replaying_migrations_or_prior_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1008-installed.json')
        original = self.plan
        previous = json.loads((self.scripts/'deployment-baseline-1.14.1007-installed.json').read_text(encoding='utf-8'))
        self.assertEqual(original['previousRevision'], '37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        for key in ('expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
                    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy'):
            self.assertEqual(original[key], previous[key])
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds], ['1.14.1009'])
        self.assertEqual(seeds[0]['releaseId'], '2026-12-29-payplanner-termination-client-link')
        self.assertTrue(seeds[0].get('releasedAt'))
        for change in (dict(previousRevision=previous['previousRevision']),
                       dict(expectedReleaseSeeds=[]),
                       dict(expectedReleaseSeeds=[dict(seeds[0], releasedAt=None)]),
                       dict(expectedReleaseSeeds=seeds + previous['expectedReleaseSeeds']),
                       dict(expectedMigration=original['expectedBaselineMigrations'][-1]),
                       dict(expectedReleaseCatalogSha256=previous['expectedReleaseCatalogSha256']),
                       dict(expectedPreviousApiSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1009_admits_only_1010_without_replaying_migrations_or_prior_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1009-installed.json')
        original = self.plan
        previous = json.loads((self.scripts/'deployment-baseline-1.14.1008-installed.json').read_text(encoding='utf-8'))
        self.assertEqual(original['previousRevision'], 'b0a59b1017783ef6d1c476d269104786f44c1afd')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        for key in ('expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
                    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy'):
            self.assertEqual(original[key], previous[key])
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds], ['1.14.1010'])
        self.assertEqual(seeds[0]['releaseId'], '2026-12-29-payplanner-max-task-alerts')
        self.assertTrue(seeds[0].get('releasedAt'))
        for change in (dict(previousRevision=previous['previousRevision']),
                       dict(expectedReleaseSeeds=[]),
                       dict(expectedReleaseSeeds=[dict(seeds[0], releasedAt=None)]),
                       dict(expectedReleaseSeeds=seeds + previous['expectedReleaseSeeds']),
                       dict(expectedMigration=original['expectedBaselineMigrations'][-1]),
                       dict(expectedReleaseCatalogSha256=previous['expectedReleaseCatalogSha256']),
                       dict(expectedPreviousApiSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1010_admits_only_1011_without_replaying_migrations_or_prior_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1010-installed.json')
        original = self.plan
        previous = json.loads((self.scripts/'deployment-baseline-1.14.1009-installed.json').read_text(encoding='utf-8'))
        self.assertEqual(original['previousRevision'], '434d1b80e5c791fdbf1fd789387ec670185081d6')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        for key in ('expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
                    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy'):
            self.assertEqual(original[key], previous[key])
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds], ['1.14.1011'])
        self.assertEqual(seeds[0]['releaseId'], '2026-12-29-payplanner-calendar-scope')
        self.assertTrue(seeds[0].get('releasedAt'))
        for change in (dict(previousRevision=previous['previousRevision']),
                       dict(expectedReleaseSeeds=[]),
                       dict(expectedReleaseSeeds=[dict(seeds[0], releasedAt=None)]),
                       dict(expectedReleaseSeeds=seeds + previous['expectedReleaseSeeds']),
                       dict(expectedMigration=original['expectedBaselineMigrations'][-1]),
                       dict(expectedReleaseCatalogSha256=previous['expectedReleaseCatalogSha256']),
                       dict(expectedPreviousApiSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1011_admits_only_1012_without_replaying_migrations_or_prior_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1011-installed.json')
        original = self.plan
        previous = json.loads((self.scripts/'deployment-baseline-1.14.1010-installed.json').read_text(encoding='utf-8'))
        self.assertEqual(original['previousRevision'], '983558e1268d6ef7f2847816ef6f9b9c419f8f7a')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        for key in ('expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
                    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy'):
            self.assertEqual(original[key], previous[key])
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds], ['1.14.1012'])
        self.assertEqual(seeds[0]['releaseId'], '2026-12-29-payplanner-calendar-totals')
        self.assertTrue(seeds[0].get('releasedAt'))
        for change in (dict(previousRevision=previous['previousRevision']),
                       dict(expectedReleaseSeeds=[]),
                       dict(expectedReleaseSeeds=[dict(seeds[0], releasedAt=None)]),
                       dict(expectedReleaseSeeds=seeds + previous['expectedReleaseSeeds']),
                       dict(expectedMigration=original['expectedBaselineMigrations'][-1]),
                       dict(expectedReleaseCatalogSha256=previous['expectedReleaseCatalogSha256']),
                       dict(expectedPreviousApiSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1012_admits_only_1013_without_replaying_migrations_or_prior_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1012-installed.json')
        original = self.plan
        previous = json.loads((self.scripts/'deployment-baseline-1.14.1011-installed.json').read_text(encoding='utf-8'))
        self.assertEqual(original['previousRevision'], '031ef6ea338655068d6154f867de41a10c3f0025')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        for key in ('expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
                    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy'):
            self.assertEqual(original[key], previous[key])
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds], ['1.14.1013'])
        self.assertEqual(seeds[0]['releaseId'], '2026-12-30-payplanner-case-finance-uploads-acts-clients')
        self.assertTrue(seeds[0].get('releasedAt'))
        for change in (dict(previousRevision=previous['previousRevision']),
                       dict(expectedReleaseSeeds=[]),
                       dict(expectedReleaseSeeds=[dict(seeds[0], releasedAt=None)]),
                       dict(expectedReleaseSeeds=seeds + previous['expectedReleaseSeeds']),
                       dict(expectedMigration=original['expectedBaselineMigrations'][-1]),
                       dict(expectedReleaseCatalogSha256=previous['expectedReleaseCatalogSha256']),
                       dict(expectedPreviousApiSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_invoice_receipts_bind_1014_and_all_seed_rows_to_one_upgrade(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-invoice-receipts.json')
        original = self.plan
        self.assertEqual(original['previousRevision'], '4a61a7964925af997a764ebe4e2bb1d1b8afe981')
        self.assertEqual(original['expectedMigration'], '20261227130010_AddInvoiceCreateReceiptsPostgreSql')
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([s['version'] for s in seeds],
                         ['1.15.1', '1.15.0'] + [f'1.14.{i}' for i in range(1106, 1014, -1)])
        for change in (dict(previousRevision='a'*40), dict(expectedMigration=None),
                       dict(expectedReleaseSeeds=seeds[1:]), dict(expectedReleaseSeeds=list(reversed(seeds))),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertTrue(self.admission(1).stderr)
        self.plan = original
        for kind in ('review', 'delta'):
            name = f'deploy-invoice-receipts-{kind}.json'
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.check_corrections_evidence('0', 1)

    def test_installed_1013_admits_only_1014_without_replaying_migrations_or_prior_seeds(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1013-installed.json')
        original = self.plan
        previous = json.loads((self.scripts/'deployment-baseline-1.14.1012-installed.json').read_text(encoding='utf-8'))
        self.assertEqual(original['previousRevision'], '2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        for key in ('expectedBaselineMigrationRows', 'expectedBaselineMigrations', 'expectedBaselineMigrationIdsSha256',
                    'expectedProtectedTables', 'expectedAddedProtectedTables', 'policy'):
            self.assertEqual(original[key], previous[key])
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds], ['1.14.1014'])
        self.assertEqual(seeds[0]['releaseId'], '2026-12-30-payplanner-task-revision-act-title')
        self.assertTrue(seeds[0].get('releasedAt'))
        for change in (dict(previousRevision=previous['previousRevision']),
                       dict(expectedReleaseSeeds=[]),
                       dict(expectedReleaseSeeds=[dict(seeds[0], releasedAt=None)]),
                       dict(expectedReleaseSeeds=seeds + previous['expectedReleaseSeeds']),
                       dict(expectedMigration=original['expectedBaselineMigrations'][-1]),
                       dict(expectedReleaseCatalogSha256=previous['expectedReleaseCatalogSha256']),
                       dict(expectedPreviousApiSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            with self.subTest(field=next(iter(change))):
                self.plan = dict(original, **change)
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1002_requires_all_five_releases_without_replaying_migrations(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1002-installed.json')
        original = self.plan
        self.assertEqual(original['previousRevision'], 'f16aa96a8678ccfd26d3eb32d73b892d08f4aaa3')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        seeds = original['expectedReleaseSeeds']
        self.assertEqual([seed['version'] for seed in seeds],
                         ['1.14.1007', '1.14.1006', '1.14.1005', '1.14.1004', '1.14.1003'])
        for change in (dict(expectedReleaseSeeds=seeds[1:]), dict(expectedReleaseSeeds=seeds[::-1]),
                       dict(expectedReleaseCatalogSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            self.plan = dict(original, **change)
            self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1001_preserves_schema_and_requires_workflow_release(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1001-installed.json')
        original = self.plan
        self.assertEqual(original['previousRevision'], 'bc3cd01c42f7faad04bc706b9f3bdae9d46ef48c')
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 277)
        self.assertEqual([seed['version'] for seed in original['expectedReleaseSeeds']],
                         ['1.14.1002'])
        for change in (dict(expectedReleaseSeeds=original['expectedReleaseSeeds'][:-1]),
                       dict(expectedReleaseCatalogSha256='f'*64),
                       dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1])):
            self.plan = dict(original, **change)
            self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def test_installed_1000_admits_only_1001_without_reapplying_corrections(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-1.14.1000-installed.json')
        self.assertEqual(self.plan['previousRevision'], '2fe009004d292d253496d43e5c26f4a1fcf4e51e')
        self.assertIsNone(self.plan['expectedMigration'])
        self.assertEqual(len(self.plan['expectedBaselineMigrationRows']), 277)
        self.assertEqual([seed['version'] for seed in self.plan['expectedReleaseSeeds']], ['1.14.1001'])
        upgrade = json.loads((self.scripts/'deployment-baseline-corrections.json').read_text(encoding='utf-8'))
        original = self.plan
        for key in ('previousRevision', 'expectedMigration', 'expectedBaselineMigrationRows', 'expectedReleaseSeeds',
                    'expectedPreviousApiSha256', 'expectedPreviousMigrationsSha256', 'expectedReleaseCatalogSha256'):
            with self.subTest(substituted=key):
                self.plan = {**original, key: upgrade[key]}
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.check_corrections_evidence('0', 0)

    def check_corrections_evidence(self, corrections, migration_count):
        for profile in ('security-center', 'corrections'):
            for kind in ('review', 'delta'):
                name = f'deploy-{profile}-{kind}.json'
                (self.root/name).write_bytes((self.scripts/name).read_bytes())
        values = self.admission().stdout
        self.assertTrue(values.startswith(self.revision+'|'+self.plan['previousRevision']+'|'))
        self.check_snapshot_profile(values, corrections)
        self.check_recovery_copy(migration_count, corrections=corrections)
        for profile in ('andrey', 'case-workflow', 'security-center', 'corrections'):
            for kind in ('review', 'delta'):
                with self.subTest(profile=profile, kind=kind):
                    path = self.root/f'deploy-{profile}-{kind}.json'
                    original = path.read_bytes()
                    path.write_text('{}')
                    self.assertIn('Only reviewed additive migrations are permitted', self.admission(1).stderr)
                    path.write_bytes(original)
        self.q['backendPackageFiles']['AppReleases/releases.json'] = 'b'*64
        self.assertIn('Qualified candidate catalog binding differs', self.admission(1).stderr)

    def test_installed_1000_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1000,
            '05e20747d19df432afdc48914a69f42bf4bbc27c69c41e40baf672fd8d3b26e5',
            'aff9d44afa3eb7ed53d41f5e43efdaddf07ca8bcc6dc182c95a5b077fd53a4df')

    def test_installed_1007_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1007,
            '9228290a4311bf8d7fa1b27ad4697d77c8b94904f08d21ba4f549c45e41984e1',
            '9454148c40c336de94fd1c995ed0baf92e7fe19b7d85e31bafb3c4d462262a39')

    def test_installed_1008_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1008,
            '9454148c40c336de94fd1c995ed0baf92e7fe19b7d85e31bafb3c4d462262a39',
            'a3918ee72e043669651a323a0b84555102bd557d0cf6fcd7fabbbe508fdeb820')

    def test_installed_1009_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1009,
            'a3918ee72e043669651a323a0b84555102bd557d0cf6fcd7fabbbe508fdeb820',
            'aadd4e7ab6c628127f2af2b3ab50abfe44f53a856c2c0138a9aaa4b6bea781ec')

    def test_installed_1010_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1010,
            'aadd4e7ab6c628127f2af2b3ab50abfe44f53a856c2c0138a9aaa4b6bea781ec',
            '9474d7c3cfe5589e2778e3a74c394df696d71e80ac091af99302f90514e5e370')

    def test_installed_1011_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1011,
            '9474d7c3cfe5589e2778e3a74c394df696d71e80ac091af99302f90514e5e370',
            'ae7a3d3688a36a98f20a9df9caf541e062eaf75655a11a2fc552198bbcc726ec')

    def test_installed_1012_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1012,
            'ae7a3d3688a36a98f20a9df9caf541e062eaf75655a11a2fc552198bbcc726ec',
            '3a146d89c5b0c75b51b4280311cc4e35b22f4db0ee1d5a8d48f4b850c423a2d9')

    def test_installed_1013_manual_transfer_requires_its_own_rollback(self):
        self.check_manual_transfer_rollback(1013,
            '3a146d89c5b0c75b51b4280311cc4e35b22f4db0ee1d5a8d48f4b850c423a2d9',
            '84c8d1c2c5e351f2b7614e8f13dfa424adbd825389d87e4af75c252320617a84')

    def check_manual_transfer_rollback(self, version, previous, expected):
        self.use_payment_reconciliation_baseline(f'deployment-baseline-1.14.{version}-installed.json')
        for profile in ('security-center', 'corrections'):
            for kind in ('review', 'delta'):
                name = f'deploy-{profile}-{kind}.json'
                (self.root/name).write_bytes((self.scripts/name).read_bytes())
        refs = self.incremental_history_fixture()
        refs[0]['sha256'] = 'af4065316e53683467949f0767612594f84811c46fcc6ba0c6e2b9b403a20205'
        self.history['previousRecoveryReceipt']['sha256'] = '2702b23997286c896864c652ba61750e1e4821112e06b8dc6ed021e45aaf306c'
        transfer = dict(profile='offsite-manual-20260922-v1', manifestSha256=self.history['currentManifestSha256'])
        self.history.update(sourceHardlinkRecords=[], manualTransfer=dict(transfer, originalManifestBase64='',
            archiveSha256=refs[0]['sha256'], manualEntriesSha256='4bd1b543ee0efeebb00660656d0e0b22f4a6a80dbb3d5d414c1b72cab6881654'))
        self.plan['historyTransfer'] = dict(transfer, previousRevision=self.plan['previousRevision'],
            releaseSha=self.revision, rollbackSha256=previous)
        self.assertIn(f'Wrong {version} rollback archive', self.admission(1).stderr)
        self.plan['historyTransfer']['rollbackSha256'] = expected
        # Even the reviewed rollback cannot authorize the empty synthetic source manifest.
        self.assertIn('Unexpected original history manifest', self.admission(1).stderr)

    def test_installed_982_accepts_only_unchanged_schema_catalog_and_no_seeds(self):
        self.check_unchanged_release('1.14.982', '785fb75c08b60bbc8c180c2e3bc95abc6b6c3b50', '1.14.981')

    def test_installed_983_accepts_only_unchanged_schema_catalog_and_no_seeds(self):
        self.check_unchanged_release('1.14.983', '57bb12270800d22ac0d320d35a80355ffe747a39', '1.14.982-881005871')

    def test_backend_speed_accepts_only_unchanged_schema_catalog_and_no_seeds(self):
        self.check_unchanged_release('1.14.983-fe10d3ced', 'fe10d3cedd3218a11d83266ac74e9a9d7965b13a', '1.14.982-881005871')

    def test_deploy_speed_accepts_only_unchanged_schema_catalog_and_no_seeds(self):
        self.check_unchanged_release('1.14.983-046ee33af', '046ee33af6f8dd8747dd92be09eb78f5b8296f63', '1.14.982-881005871')

    def check_unchanged_release(self, version, revision, source):
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.use_payment_reconciliation_baseline(f'deployment-baseline-{version}-installed.json')
        self.assertEqual(self.plan['previousRevision'], revision)
        self.assertEqual(len(self.plan['expectedBaselineMigrationRows']), 274)
        self.assertEqual(self.plan['expectedReleaseSeeds'], [])
        self.assertIsNone(self.plan['expectedMigration'])
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+self.plan['previousRevision']+'|'))
        prior = json.loads((self.scripts/f'deployment-baseline-{source}-installed.json').read_text(encoding='utf-8'))
        self.q['expectedReleaseSeeds'] = prior['expectedReleaseSeeds']
        self.assertIn('Only the reviewed new release entries may be inserted', self.admission(1).stderr)
        self.plan['expectedReleaseSeeds'] = prior['expectedReleaseSeeds']
        self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan['expectedReleaseSeeds'] = []
        self.q['expectedReleaseSeeds'] = []
        self.q['backendPackageFiles']['AppReleases/releases.json'] = 'b'*64
        self.assertIn('Qualified candidate catalog binding differs', self.admission(1).stderr)

    def test_security_center_requires_one_migration_from_exact_978_not_an_installed_only_plan(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-security-center.json')
        self.assertEqual(self.plan['previousRevision'], '1ae00787b782f1faea18164f26f0f9b5c02a1396')
        self.assertEqual(len(self.plan['expectedBaselineMigrationRows']), 273)
        self.assertEqual(self.plan['expectedMigration'], '20261214080905_AddSecurityCenterPostgreSql')
        self.assertEqual([seed['version'] for seed in self.plan['expectedReleaseSeeds']], ['1.14.979'])
        original = copy.deepcopy(self.plan)
        for change in [
            dict(expectedMigration=None), dict(expectedMigration=original['expectedMigration']+'+Unexpected'),
            dict(previousRevision='1d22c130013436b8f493225ddc7b2b9ee2b20ae0'),
            dict(expectedReleaseSeeds=[]), dict(expectedPreviousApiSha256='f'*64),
            dict(expectedBaselineMigrationRows=original['expectedBaselineMigrationRows'][:-1]),
        ]:
            self.plan = dict(original, **change)
            self.assertIn('Reassess changed production baseline', self.admission(1).stderr)

    def test_security_center_admits_only_the_reviewed_upgrade_and_protects_prior_tables(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-security-center.json')
        for name in ('deploy-security-center-review.json', 'deploy-security-center-delta.json'):
            (self.root/name).write_bytes((self.scripts/name).read_bytes())
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+self.plan['previousRevision']+'|'))
        for profile in ('andrey', 'case-workflow', 'security-center'):
            with self.subTest(profile=profile):
                path = self.root/f'deploy-{profile}-delta.json'
                original = path.read_bytes()
                path.write_text('{}')
                self.assertIn('Reviewed unified schema fixture changed', self.admission(1).stderr)
                path.write_bytes(original)
        self.q['backendPackageFiles']['AppReleases/releases.json'] = 'b'*64
        self.assertIn('Qualified candidate catalog binding differs', self.admission(1).stderr)

    def check_installed_admits_reviewed_catalog(self, installed_version, version, item_count, migration_count=267):
        self.use_payment_reconciliation_baseline(f'deployment-baseline-{installed_version}-installed.json')
        original = copy.deepcopy(self.plan)
        seed, = original['expectedReleaseSeeds']
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual(len(original['expectedBaselineMigrationRows']), migration_count)
        self.assertEqual(len(original['expectedProtectedTables']), 16)
        self.assertEqual((seed['version'], len(seed['items'])), (version, item_count))
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+original['previousRevision']+'|'))
        self.plan['expectedReleaseSeeds'][0]['items'].pop()
        self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.q['backendPackageFiles']['AppReleases/releases.json'] = 'b'*64
        self.assertIn('Qualified candidate catalog binding differs', self.admission(1).stderr)

    def test_installed_andrey_delivery_requires_exact_source_and_one_reviewed_release_seed(self):
        self.use_payment_reconciliation_baseline('deployment-baseline-andrey-installed.json')
        original = copy.deepcopy(self.plan)
        self.assertIsNone(original['expectedMigration'])
        self.assertEqual([(seed['releaseId'], seed['version']) for seed in original['expectedReleaseSeeds']],
                         [('2026-12-04-crm-follow-up', '1.14.966')])
        self.assertEqual(len(original['expectedReleaseSeeds'][0]['items']), 7)
        self.assertEqual(len(original['expectedBaselineMigrationRows']), 267)
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'+original['previousRevision']+'|'))
        for field, value in [('expectedPreviousApiSha256', 'b'*64), ('expectedMigration', 'unknown'),
                             ('expectedBaselineMigrationRows', original['expectedBaselineMigrationRows'][:-1]),
                             ('expectedReleaseSeeds', []),
                             ('expectedReleaseCatalogSha256', 'b'*64)]:
            with self.subTest(field=field):
                self.plan = copy.deepcopy(original)
                self.plan[field] = value
                self.assertIn('Reassess changed production baseline', self.admission(1).stderr)
        self.plan = original
        self.q['expectedReleaseSeeds'][0]['items'][5]['text'] = 'Unreviewed approval'
        self.assertIn('Only the reviewed new release entries may be inserted', self.admission(1).stderr)

    def test_rejects_changes_to_the_reviewed_current_baseline(self):
        for filename in ['deployment-baseline-act-annual.json', 'deployment-baseline-current.json']:
            self.use_payment_reconciliation_baseline(filename)
            original = copy.deepcopy(self.plan)
            for key, value in [('previousRevision', 'b'*40), ('expectedPreviousApiSha256', 'c'*64),
                               ('expectedPreviousMigrationsSha256', 'd'*64), ('expectedMigration', 'unreviewed'),
                               ('expectedBaselineMigrationRows', []),
                               ('expectedReleaseSeeds', [] if original['expectedReleaseSeeds'] else [{'version': '1.14.947'}])]:
                with self.subTest(filename=filename, key=key):
                    self.plan = copy.deepcopy(original)
                    self.plan[key] = value
                    self.assertIn('Reassess changed production baseline', self.admission(1).stderr)

    def use_current_candidate(self):
        baseline = json.loads((self.scripts/'deployment-baseline.json').read_text(encoding='utf-8'))
        for key in ['expectedMigration', 'expectedReleaseSeeds', 'expectedReleaseCatalogSha256']:
            self.plan[key] = copy.deepcopy(baseline[key])
        self.q['expectedReleaseSeeds'] = copy.deepcopy(self.plan['expectedReleaseSeeds'])
        self.q['activeReleaseJsonSha256'] = baseline['expectedReleaseCatalogSha256']
        self.q['backendPackageFiles']['AppReleases/releases.json'] = baseline['expectedReleaseCatalogSha256']

    def test_exact_candidate_is_admitted_before_any_shell_phase(self):
        self.use_current_candidate()
        self.assertEqual(len(self.plan['expectedMigration'].split('+')), 18)
        self.assertEqual(len(self.plan['expectedReleaseSeeds']), 770)
        self.assertEqual([seed['version'] for seed in self.plan['expectedReleaseSeeds'][:5]], ['1.14.912', '1.14.911', '1.14.910', '1.14.909', '1.14.908'])
        self.assertTrue(all(seed['isActive'] is True for seed in self.plan['expectedReleaseSeeds'][:5]))
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'))

    def test_candidate_rejects_migration_and_release_substitutions(self):
        self.use_current_candidate()
        original = copy.deepcopy(self.plan)
        mutations = [lambda p: p.update(expectedMigration='+'.join(p['expectedMigration'].split('+')[:-1])),
                     lambda p: p.update(expectedMigration='+'.join(reversed(p['expectedMigration'].split('+')))),
                     lambda p: p['expectedReleaseSeeds'].pop(),
                     lambda p: p['expectedReleaseSeeds'].reverse(),
                     lambda p: p['expectedReleaseSeeds'][0].update(isActive=False),
                     lambda p: p['expectedReleaseSeeds'][0]['items'][0].update(text='unreviewed'),
                     lambda p: p.update(expectedReleaseCatalogSha256='c'*64)]
        for mutate in mutations:
            self.plan = copy.deepcopy(original)
            mutate(self.plan)
            self.admission(1)

    def test_candidate_requires_the_qualified_catalog_bytes_and_exact_seed_output(self):
        self.use_current_candidate()
        original = copy.deepcopy(self.q)
        for mutate in [lambda q: q.update(activeReleaseJsonSha256='c'*64),
                       lambda q: q['backendPackageFiles'].pop('AppReleases/releases.json'),
                       lambda q: q['backendPackageFiles'].update({'AppReleases/releases.json': 'c'*64}),
                       lambda q: q['expectedReleaseSeeds'].pop()]:
            self.q = copy.deepcopy(original)
            mutate(self.q)
            self.admission(1)

    def test_candidate_rejects_changed_review_or_schema_fixture(self):
        self.use_current_candidate()
        for name in ['deploy-roadmap-candidate-review.json', 'deploy-roadmap-candidate-delta.json']:
            path = self.root/name
            raw = path.read_bytes()
            value = json.loads(raw)
            if name.endswith('review.json'): value['releaseSeedsCount'] += 1
            else: value['columns']['added'][0]['type'] = 'unreviewed'
            path.write_text(json.dumps(value), encoding='utf-8')
            self.admission(1)
            path.write_bytes(raw)

    def test_recovery_copy_keeps_an_independently_usable_reviewed_proof(self):
        self.use_current_candidate()
        self.admission()
        self.check_recovery_copy(18)

    def check_recovery_copy(self, migration_count, corrections='0'):
        backup = self.root/'recovery'
        backup.mkdir()
        source = (self.scripts/'deploy-vps.sh').read_text(encoding='utf-8')
        self.assertEqual(source.count('cp -a "$SELF" "$DB_PROOF"'), 1)
        start = source.index('cp -a "$SELF" "$DB_PROOF"')
        commands = source[start:source.index('CHECKPOINT=systemd-inputs', start)]
        env = {**os.environ, 'CORRECTIONS': corrections, 'OLD': self.plan['previousRevision'],
               'HERE': self.root.as_posix(), 'SELF': (self.root/'deploy-vps.sh').as_posix(),
               'DB_PROOF': (self.root/'deploy-db-proof.py').as_posix(),
               'HISTORY_PROOF': (self.root/'deploy-history-source-proof.py').as_posix(),
               'STOPPED_PROOF': (self.root/'deploy-stopped-source-proof.py').as_posix(), 'BACKUP': backup.as_posix()}
        bash = 'C:/Program Files/Git/bin/bash.exe' if os.name == 'nt' else 'bash'
        copied = subprocess.run([bash, '-ec', commands], env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(copied.returncode, 0, copied.stderr)
        verify = '''import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('copied_proof',sys.argv[1]);proof=importlib.util.module_from_spec(spec);spec.loader.exec_module(proof)
assert len(proof.validate_candidate_plan(json.load(open(sys.argv[2],encoding='utf-8'))))==int(sys.argv[3])
'''
        result = subprocess.run([sys.executable, '-B', '-', str(backup/'deploy-db-proof.py'), str(self.root/'installer-plan.json'), str(migration_count)],
                                input=verify, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_reviewed_payment_migration_is_admitted_only_by_its_exact_id(self):
        self.plan['expectedMigration'] = '20261027005432_AddPaymentCreateAttempts'
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'))
        self.plan['expectedMigration'] += '_unexpected'
        self.admission(1)

    def test_reviewed_payment_and_history_pair_is_admitted_only_exactly(self):
        self.plan['expectedMigration'] = '20261027005432_AddPaymentCreateAttempts+20261027014154_AddPersonalChatHistory'
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'))
        self.plan['expectedMigration'] += '_unexpected'
        self.admission(1)

    def test_local_evidence_cannot_replace_ci_qualification(self):
        self.q['executionKind'] = 'local-passed-tests'
        self.assertIn('Actual CI qualification required', self.admission(1).stderr)

    def test_each_mandatory_producer_must_have_succeeded(self):
        for name in self.q['needs']:
            with self.subTest(name=name):
                self.q['needs'][name]['result'] = 'failure'
                self.admission(1)
                self.q['needs'][name]['result'] = 'success'

    def test_previous_production_revision_cannot_be_rebased_by_guess(self):
        self.plan['previousRevision'] = 'b'*40
        self.assertIn('Reassess changed production baseline', self.admission(1).stderr)

    def test_unsafe_backward_restart_or_migration_rejected(self):
        for key, value in [('rollbackAfterStartup', 'restart-old'), ('expectedMigration', 'new-migration')]:
            old = self.plan[key]
            self.plan[key] = value
            self.admission(1)
            self.plan[key] = old

    def test_changed_helper_bytes_fail_before_a_server_phase(self):
        (self.root/'deploy-stopped-source-proof.py').write_text('changed')
        self.assertIn('Stopped source proof changed', self.admission(1).stderr)

    def test_missing_offsite_coverage_or_stale_manifest_rejected(self):
        self.history['coverage'].pop('fixture.backup')
        self.admission(1)

    def test_producer_artifact_or_workflow_identity_substitution_rejected(self):
        for key, value in [('workflowSha', 'b'*40), ('backendArtifactId', self.q['frontendArtifactId'])]:
            old = self.q[key]
            self.q[key] = value
            self.admission(1)
            self.q[key] = old

    def test_protected_document_tables_cannot_be_omitted(self):
        self.plan['expectedProtectedTables'].remove('Acts')
        self.admission(1)



    def test_annual_admission_rejects_changed_review_schema_or_source_allowlist(self):
        self.use_payment_reconciliation_baseline()
        self.assertEqual(self.plan['previousRevision'], '9dc737ed3ae1b586789bbfcee34036db6e8bb728')
        self.assertEqual(self.plan['expectedMigration'], '20261111140010_AddActAnnualNumberingPostgreSql')
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'))
        for name in ['deploy-act-annual-review.json', 'deploy-act-annual-delta.json']:
            path = self.root/name
            original = path.read_bytes()
            value = json.loads(original)
            if name.endswith('review.json'):
                value['migrationIds'].append('unreviewed')
            else:
                value['columns']['added'][0]['type'] = 'unreviewed'
            path.write_text(json.dumps(value), encoding='utf-8')
            self.admission(1)
            path.write_bytes(original)

class DeploymentValidationMarkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='pp-deploy-validation-')
        self.addCleanup(self.temp.cleanup)
        self.marker = Path(self.temp.name)/'.deploy-validation-pending'
        self.revision = 'a'*40
        self.source = (Path(__file__).parent/'deploy-vps.sh').read_text()
        self.body = re.search(r"deployment_validation_marker\(\).*?<<'PY'\n(.*?)\nPY", self.source, re.S).group(1)

    def invoke(self, action, revision=None):
        return subprocess.run([sys.executable, '-c', self.body, str(self.marker), revision or self.revision, action],
                              capture_output=True, text=True, timeout=10)

    def test_exact_owned_marker_can_be_created_and_cleared(self):
        self.assertEqual(self.invoke('create').returncode, 0)
        self.assertEqual(self.marker.read_bytes(), (self.revision+'\n').encode('ascii'))
        self.assertEqual(self.invoke('clear').returncode, 0)
        self.assertFalse(self.marker.exists())

    def test_existing_or_changed_marker_is_retained_for_recovery(self):
        self.assertEqual(self.invoke('create').returncode, 0)
        self.assertNotEqual(self.invoke('create').returncode, 0)
        self.assertNotEqual(self.invoke('clear', 'b'*40).returncode, 0)
        self.assertTrue(self.marker.exists())
        self.marker.write_text('changed')
        self.assertNotEqual(self.invoke('clear').returncode, 0)
        self.assertEqual(self.marker.read_text(), 'changed')

    def test_marker_is_created_after_stopped_checks_and_cleared_after_public_verification(self):
        stopped = self.source.index('same_db "$BACKUP/database-before.json" "$BACKUP/database-installed-stopped.json"')
        create = self.source.index('\ndeployment_validation_marker create\n')
        start = self.source.index('STARTUP_ATTEMPTED=true\n')
        proof = self.source.index('same_db "$BACKUP/database-before.json" "$BACKUP/database-started.json" startup')
        public = self.source.index('\npublic_check\n')
        clear = self.source.index('\ndeployment_validation_marker clear\n')
        self.assertLess(stopped, create)
        self.assertLess(create, start)
        self.assertLess(start, proof)
        self.assertLess(proof, public)
        self.assertLess(public, clear)
        self.assertIn('"$VALIDATION_MARKER_CREATED" == true && "$STARTUP_ATTEMPTED" == false', self.source)

    def test_validating_startup_finishes_before_normal_runtime(self):
        validation = self.source.index('\nwait_for_local_api validation\n')
        proof = self.source.index('same_db "$BACKUP/database-before.json" "$BACKUP/database-started.json" startup')
        front = self.source.index('\npublic_check\n')
        cleared = self.source.index('\ndeployment_validation_marker clear\n')
        normal_health = self.source.index('\nwait_for_local_api normal\n')
        same_pid = self.source.index('"$validation_pid" == "$normal_pid"')
        phases = [validation, proof, front, cleared, normal_health, same_pid]
        self.assertEqual(sorted(phases), phases)
        installed = self.source[self.source.index('\nSWITCHED=true\n'):]
        self.assertEqual(installed.count('\nsystemctl start "$SERVICE"\n'), 1)
        self.assertNotIn('systemctl restart', installed)

    def test_health_requires_the_expected_startup_mode(self):
        probe = self.source.split('python3 - "$body" "$headers" "$mode" <<\'PY\'\n', 1)[1].split('\nPY', 1)[0]
        with tempfile.TemporaryDirectory(prefix='pp-validation-health-') as temp:
            body = Path(temp)/'health.json'
            headers = Path(temp)/'headers.txt'
            marker = 'X-PayPlanner-Startup-Validation: pending\n'
            for mode, response, status, expected in [
                ('validation', marker, 'ok', 0),
                ('validation', '', 'ok', 1),
                ('validation', marker + marker, 'ok', 1),
                ('validation', marker, 'degraded', 1),
                ('normal', '', 'ok', 0),
                ('normal', '', 'degraded', 1),
                ('normal', marker, 'ok', 1),
                ('unknown', '', 'ok', 1)
            ]:
                with self.subTest(mode=mode, response=response, status=status):
                    body.write_text(json.dumps({'status': status}), encoding='utf-8')
                    headers.write_text('HTTP/1.1 200 OK\n'+response+'\n', encoding='utf-8')
                    result = subprocess.run([sys.executable, '-c', probe, str(body), str(headers), mode],
                                            text=True, capture_output=True, check=False)
                    self.assertEqual(expected, result.returncode, result.stderr)


if __name__ == '__main__':
    unittest.main()
