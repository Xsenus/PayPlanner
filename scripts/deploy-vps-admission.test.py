"""Exercise the installer's exact admission body without invoking its shell phases."""
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest


class DeliveryAdmissionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='pp-ci-admission-fixture-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.scripts = Path(__file__).parent
        self.sources = ['deploy-vps.sh', 'deploy-db-proof.py', 'deploy-history-source-proof.py', 'deploy-stopped-source-proof.py', 'deploy-roadmap-candidate-review.json', 'deploy-roadmap-candidate-delta.json']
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
        self.assertTrue(self.admission().stdout.startswith(self.revision+'|'))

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
        backup = self.root/'recovery'
        backup.mkdir()
        source = (self.scripts/'deploy-vps.sh').read_text(encoding='utf-8')
        commands = [line.strip() for line in source.splitlines() if line.strip().startswith('cp -a "$SELF" "$DB_PROOF"')]
        self.assertEqual(len(commands), 1)
        env = {**os.environ, 'HERE': self.root.as_posix(), 'SELF': (self.root/'deploy-vps.sh').as_posix(),
               'DB_PROOF': (self.root/'deploy-db-proof.py').as_posix(),
               'HISTORY_PROOF': (self.root/'deploy-history-source-proof.py').as_posix(),
               'STOPPED_PROOF': (self.root/'deploy-stopped-source-proof.py').as_posix(), 'BACKUP': backup.as_posix()}
        bash = 'C:/Program Files/Git/bin/bash.exe' if os.name == 'nt' else 'bash'
        copied = subprocess.run([bash, '-c', commands[0]], env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(copied.returncode, 0, copied.stderr)
        verify = '''import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('copied_proof',sys.argv[1]);proof=importlib.util.module_from_spec(spec);spec.loader.exec_module(proof)
assert len(proof.validate_candidate_plan(json.load(open(sys.argv[2],encoding='utf-8'))))==18
'''
        result = subprocess.run([sys.executable, '-B', '-', str(backup/'deploy-db-proof.py'), str(self.root/'installer-plan.json')],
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


class ActiveDatabasePreflightTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='pp-active-preflight-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.trace = self.root/'trace.txt'
        self.source = (Path(__file__).parent/'deploy-vps.sh').read_text(encoding='utf-8')
        self.bash = 'C:/Program Files/Git/bin/bash.exe' if os.name == 'nt' else 'bash'

    def run_shell(self, body, **settings):
        env = {**os.environ, 'BACKUP': self.root.as_posix(), 'TRACE': self.trace.as_posix(),
               'DB_PROOF': 'fixture-db-proof.py', 'PLAN': 'fixture-plan.json',
               'SERVICE': 'payplanner.service', **settings}
        return subprocess.run([self.bash, '-c', 'set -Eeuo pipefail\n'+body],
                              env=env, capture_output=True, text=True, timeout=15)

    def test_active_and_stopped_baselines_are_captured_without_a_prior_baseline(self):
        function = self.source.split('db_proof() {\n', 1)[1].split('\nsame_db() {', 1)[0]
        function = 'db_proof() {\n'+function
        stub = '''python3() {
  if [[ "$1" == "$DB_PROOF" ]]; then
    printf '%s\\n' "$#" "$@" >> "$TRACE"
  fi
}
'''
        for name, expected in [('database-active.json', 2), ('database-before.json', 2),
                               ('database-after-dump.json', 3)]:
            with self.subTest(name=name):
                self.trace.unlink(missing_ok=True)
                result = self.run_shell(stub+function+'\ndb_proof "$BACKUP/'+name+'"\n')
                self.assertEqual(result.returncode, 0, result.stderr)
                arguments = self.trace.read_text(encoding='utf-8').splitlines()
                self.assertEqual(int(arguments[0]), expected)
                self.assertEqual(arguments[1:3], ['fixture-db-proof.py', (self.root/name).as_posix()])
                if expected == 3:
                    self.assertEqual(arguments[3], (self.root/'database-before.json').as_posix())

    def run_stop_boundary(self, active_failure='false', stopped_failure='false'):
        start = self.source.index('  history_check "$BACKUP/history-active.private.json"')
        end_line = '  history_check "$BACKUP/history-stopped.private.json"'
        end = self.source.index(end_line, start)+len(end_line)
        stubs = '''history_check() { printf 'history:%s\\n' "${1##*/}" >> "$TRACE"; }
db_proof() {
  printf 'database:%s\\n' "${1##*/}" >> "$TRACE"
  if [[ "$1" == "$BACKUP/database-active.json" && "$ACTIVE_FAILURE" == true ]]; then return 73; fi
  if [[ "$1" == "$BACKUP/database-before.json" && "$STOPPED_FAILURE" == true ]]; then return 74; fi
}
systemctl() { printf 'service:%s\\n' "$*" >> "$TRACE"; }
service_inactive() { printf 'inactive\\n' >> "$TRACE"; }
preserved_tree() { printf 'preserved\\n' >> "$TRACE"; }
'''
        result = self.run_shell(stubs+self.source[start:end],
                                ACTIVE_FAILURE=active_failure, STOPPED_FAILURE=stopped_failure)
        return result, self.trace.read_text(encoding='utf-8').splitlines()

    def test_active_database_rejection_leaves_the_running_service_untouched(self):
        result, trace = self.run_stop_boundary(active_failure='true')
        self.assertEqual(result.returncode, 73, result.stderr)
        self.assertEqual(trace, ['history:history-active.private.json', 'database:database-active.json'])

    def test_success_keeps_both_active_and_stopped_database_checks(self):
        result, trace = self.run_stop_boundary()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(trace, ['history:history-active.private.json', 'database:database-active.json',
                                'service:stop payplanner.service', 'inactive', 'preserved',
                                'database:database-before.json', 'history:history-stopped.private.json'])

    def test_state_drift_after_the_active_check_is_still_rejected_when_stopped(self):
        result, trace = self.run_stop_boundary(stopped_failure='true')
        self.assertEqual(result.returncode, 74, result.stderr)
        self.assertEqual(trace, ['history:history-active.private.json', 'database:database-active.json',
                                'service:stop payplanner.service', 'inactive', 'preserved',
                                'database:database-before.json'])


if __name__ == '__main__':
    unittest.main()
