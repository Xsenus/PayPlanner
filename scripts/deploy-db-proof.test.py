"""Pure fixtures only: importing the verifier must never invoke PostgreSQL."""
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('database_proof', Path(__file__).with_name('deploy-db-proof.py'))
proof = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proof)


class DatabaseProofTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='pp-database-proof-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.plan = json.loads(Path(__file__).with_name('deployment-baseline.json').read_text(encoding='utf-8'))
        self.plan['expectedMigration'] = None
        self.plan['expectedReleaseSeeds'] = []
        tables = self.plan['expectedProtectedTables']
        self.assertEqual(len(tables), 16)
        columns = [dict(table=t, name=proof.POLICY_COLUMN, type='character varying(32)', nullable=True,
                        default=None, identity='', generated='', collation='pg_catalog.default')
                   for t in proof.POLICY_TABLES]
        self.before = dict(schemaVersion=2, utc='2026-10-26T00:00:00+00:00', baselineSha256=None,
                           fingerprints=[dict(table=t, count=1, hash='a'*32) for t in tables],
                           projectionColumns={t: [proof.POLICY_COLUMN] if t in proof.POLICY_TABLES else ['Id'] for t in tables},
                           schemaColumns=columns, schemaObjects={'constraints': ['existing']},
                           controls=dict(legacyActive=0, pendingContractor=0, invalidIndexes=0, invalidConstraints=0,
                                         migrations=self.plan['expectedBaselineMigrations']),
                           migrationRows=self.plan['expectedBaselineMigrationRows'],
                           newPolicyNonNullCounts={t: 0 for t in proof.POLICY_TABLES},
                           releaseRows=[dict(Id=1, ReleaseId='published', Title='user-edited title')],
                           releaseItems=[dict(Id=1, AppReleaseId=1, Text='published item')],
                           releaseSeen=dict(count=3, hash='seen'))
        self.a_path = self.root/'before.json'
        self.a_path.write_text(json.dumps(self.before))
        self.after = copy.deepcopy(self.before)
        self.after['utc'] = '2026-10-26T00:01:00+00:00'
        self.after['baselineSha256'] = proof.digest(self.a_path)

    def compare(self, phase='unchanged'):
        plan, after = self.root/'plan.json', self.root/'after.json'
        plan.write_text(json.dumps(self.plan))
        after.write_text(json.dumps(self.after))
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            proof.compare(str(plan), str(self.a_path), str(after), phase)
        return json.loads(output.getvalue())

    def add_seed(self, seed=None, *, update_plan=True):
        if seed is None:
            seed = dict(releaseId='new-reviewed', version='1.14.143', releasedAt='2026-10-26T00:00:00Z',
                        title='New', summary='Available', isActive=True, source='agent',
                        items=[dict(type='fixed', text='Visible fix')])
        if update_plan:
            self.plan['expectedReleaseSeeds'] = [seed]
        release_id = 1 + max(row['Id'] for row in self.after['releaseRows'])
        first_item_id = 1 + max(row['Id'] for row in self.after['releaseItems'])
        self.after['releaseRows'].append(dict(Id=release_id, ReleaseId=seed['releaseId'], Version=seed['version'],
            ReleasedAt=seed['releasedAt'], Title=seed['title'], Summary=seed['summary'], IsActive=True,
            Source='agent', CreatedAt='2026-10-26T00:00:30Z', UpdatedAt='2026-10-26T00:00:30Z',
            CreatedByUserId=None, CreatedByUserName=None, UpdatedByUserId=None, UpdatedByUserName=None))
        self.after['releaseItems'].extend(dict(Id=n+first_item_id, AppReleaseId=release_id, Type=item['type'], Text=item['text'], SortOrder=n)
                                          for n,item in enumerate(seed['items']))

    def test_control_failure_reports_only_known_nonzero_counts(self):
        controls = dict(self.before['controls'], legacyActive=2, invalidConstraints=1, extra='private')
        with self.assertRaises(AssertionError) as error:
            proof.require_clean_controls(controls)
        self.assertEqual(str(error.exception), 'Unsafe database controls: legacyActive=2, invalidConstraints=1')

    def test_all_four_controls_block_invalid_counts_even_with_unchanged_snapshots(self):
        for key in ('legacyActive', 'pendingContractor', 'invalidIndexes', 'invalidConstraints'):
            for value in (1, False, None, -1, 0.0, 'private'):
                with self.subTest(key=key, value=value):
                    controls = dict(self.before['controls'])
                    controls[key] = value
                    with self.assertRaisesRegex(AssertionError, key) as error:
                        proof.require_clean_controls(controls)
                    self.assertNotIn('private', str(error.exception))
            controls = dict(self.before['controls'])
            del controls[key]
            with self.assertRaisesRegex(AssertionError, key):
                proof.require_clean_controls(controls)
        for snapshot in (self.before, self.after):
            snapshot['controls']['legacyActive'] = 2
        self.a_path.write_text(json.dumps(self.before))
        self.after['baselineSha256'] = proof.digest(self.a_path)
        with self.assertRaisesRegex(AssertionError, 'legacyActive=2'):
            self.compare()

    def test_unchanged_complete_scope(self):
        result = self.compare()
        self.assertEqual(result['protectedTables'], 16)
        self.assertTrue(result['releaseCatalogUnchanged'])

    def configure_installed_catalog(self, annual=False):
        current = json.loads(Path(__file__).with_name('deployment-baseline-act-annual.json').read_text(encoding='utf-8'))
        if annual:
            delta = proof.read_json(Path(__file__).with_name('deploy-act-annual-delta.json'))
            migration = delta['migrations']['added'][0]
            current['expectedBaselineMigrations'] = sorted(current['expectedBaselineMigrations'] + [migration['MigrationId']])
            current['expectedBaselineMigrationRows'] = sorted(current['expectedBaselineMigrationRows'] + [migration], key=lambda row: row['MigrationId'])
            current['expectedBaselineMigrationIdsSha256'] = hashlib.sha256(proof.canonical(current['expectedBaselineMigrations']).encode()).hexdigest()
        for key in ['expectedBaselineMigrations', 'expectedBaselineMigrationRows', 'expectedBaselineMigrationIdsSha256']:
            self.plan[key] = current[key]
        self.before['controls']['migrations'] = self.plan['expectedBaselineMigrations']
        self.before['migrationRows'] = self.plan['expectedBaselineMigrationRows']
        self.before['chatHistoryNonDefaults'] = 2
        for prefix, tables in [('chat', proof.CHAT_TABLES), ('supplemental', proof.SUPPLEMENTAL_TABLES)]:
            self.before[prefix + 'ProjectionColumns'] = {table: ['Id'] for table in tables}
            self.before[prefix + 'Fingerprints'] = [dict(table=table, count=1, hash='b'*32) for table in tables]
            self.before['schemaColumns'].extend(dict(table=table, name='Id') for table in tables)
        policy_tables = set(proof.POLICY_TABLES)
        self.before['schemaColumns'].extend(dict(table=table, name='Id')
                                            for table in self.before['projectionColumns'] if table not in policy_tables)
        if annual:
            annual_columns = sorted(
                (column for column in delta['columns']['added'] if column['table'] in proof.ACT_ANNUAL_NEW_TABLES),
                key=lambda column: (column['table'], column['position']),
            )
            columns = {table: [column['name'] for column in annual_columns if column['table'] == table]
                       for table in proof.ACT_ANNUAL_NEW_TABLES}
            self.before['actAnnualProjectionColumns'] = columns
            self.before['actAnnualNewTableCounts'] = {table: 2 for table in columns}
            self.before['actAnnualFingerprints'] = [
                dict(table=table, count=2, hash='c'*32) for table in columns
            ]
            self.before['schemaColumns'].extend(annual_columns)
            self.before['schemaObjects']['constraints'].extend(
                row for row in delta['constraints']['added'] if row['table'] in proof.ACT_ANNUAL_NEW_TABLES
            )
        self.refresh_proof_pair()
        self.add_seed()

    def refresh_proof_pair(self):
        self.a_path.write_text(json.dumps(self.before))
        self.after = copy.deepcopy(self.before)
        self.after['utc'] = '2026-10-26T00:01:00+00:00'
        self.after['baselineSha256'] = proof.digest(self.a_path)

    def test_installed_227_release_preserves_migration_chat_and_cash_state(self):
        self.configure_installed_catalog()
        result = self.compare('startup')
        self.assertEqual(result['migrationBaselineCount'], 227)
        self.assertEqual(result['protectedChatTables'], len(proof.CHAT_TABLES))
        self.assertEqual(result['protectedSupplementalTables'], len(proof.SUPPLEMENTAL_TABLES))
        self.after['supplementalFingerprints'][0]['hash'] = 'changed'
        with self.assertRaisesRegex(AssertionError, 'cash and request rows'):
            self.compare('startup')

    def test_installed_228_release_preserves_nonempty_annual_act_chat_and_cash_tables(self):
        self.configure_installed_catalog(annual=True)
        result = self.compare('startup')
        self.assertEqual(result['migrationBaselineCount'], 228)
        self.assertEqual(result['protectedActAnnualTables'], 2)
        self.assertEqual(result['protectedChatTables'], 6)
        self.assertEqual(result['protectedSupplementalTables'], 4)
        version = self.after['migrationRows'][-1]['ProductVersion']
        self.after['migrationRows'][-1]['ProductVersion'] = 'changed'
        with self.assertRaisesRegex(AssertionError, 'ProductVersion'):
            self.compare('startup')
        self.after['migrationRows'][-1]['ProductVersion'] = version
        for key, error in [('chatFingerprints', 'Existing chat rows'),
                           ('supplementalFingerprints', 'Existing cash and request rows')]:
            with self.subTest(key=key):
                rows = self.after[key]
                original = rows[0]['hash']
                rows[0]['hash'] = 'd'*32
                with self.assertRaisesRegex(AssertionError, error):
                    self.compare('startup')
                rows[0]['hash'] = original

    def test_installed_228_rejects_changed_annual_act_contents_with_same_counts(self):
        self.configure_installed_catalog(annual=True)
        for row in self.after['actAnnualFingerprints']:
            with self.subTest(table=row['table']):
                row['hash'] = 'd'*32
                with self.assertRaisesRegex(AssertionError, 'Existing annual-act rows changed'):
                    self.compare('startup')
                row['hash'] = 'c'*32

    def test_installed_228_rejects_removing_a_postgresql18_not_null_constraint(self):
        self.configure_installed_catalog(annual=True)
        before = self.before['schemaObjects']['constraints']
        native = [row for row in before if isinstance(row, dict) and row['definition'].startswith('NOT NULL ')]
        self.assertEqual(len(native), 7)
        after = self.after['schemaObjects']['constraints']
        for row in native:
            with self.subTest(constraint=row['name']):
                self.after['schemaObjects']['constraints'] = [item for item in after if item != row]
                with self.assertRaisesRegex(AssertionError, 'Unexpected schema mutation'):
                    self.compare('startup')

    def test_installed_228_requires_every_annual_act_column_and_both_tables(self):
        self.configure_installed_catalog(annual=True)
        self.before['actAnnualProjectionColumns']['ActAnnualNumberCounters'] = ['Year']
        self.refresh_proof_pair()
        with self.assertRaisesRegex(AssertionError, 'must include every baseline column'):
            self.compare()
        self.before['actAnnualProjectionColumns']['ActAnnualNumberCounters'].append('LastNumber')
        self.refresh_proof_pair()
        self.after['actAnnualFingerprints'].pop()
        with self.assertRaisesRegex(AssertionError, 'fingerprint scope changed'):
            self.compare()

    def test_installed_228_cannot_collect_or_compare_without_a_pinned_annual_projection(self):
        self.configure_installed_catalog(annual=True)
        self.assertEqual(len(self.before['migrationRows']), 228)
        columns = self.after['schemaColumns']
        counts = self.after['actAnnualNewTableCounts']
        migrations = self.after['migrationRows']
        self.assertEqual(proof.act_annual_projection(columns, counts, migrations, self.before),
                         self.before['actAnnualProjectionColumns'])
        del self.before['actAnnualProjectionColumns']
        with self.assertRaisesRegex(AssertionError, 'Pinned annual-act table projection differs'):
            proof.act_annual_projection(columns, counts, migrations, self.before)
        self.refresh_proof_pair()
        with self.assertRaisesRegex(AssertionError, 'Installed annual-act projection scope changed'):
            self.compare()

    def test_installed_228_rejects_unreviewed_migration_even_with_updated_plan_hash(self):
        self.configure_installed_catalog(annual=True)
        migrations = self.plan['expectedBaselineMigrations']
        migrations[0] = '00000000000000_UnreviewedMigration'
        self.plan['expectedBaselineMigrationIdsSha256'] = hashlib.sha256(proof.canonical(migrations).encode()).hexdigest()
        with self.assertRaisesRegex(AssertionError, 'exact installed annual-act migration catalog'):
            self.compare('startup')

    def test_reviewed_insert_only_at_startup_and_receipt_is_truthful(self):
        self.add_seed()
        with self.assertRaisesRegex(AssertionError, 'before startup'):
            self.compare()
        result = self.compare('startup')
        self.assertEqual(result['phase'], 'startup')
        self.assertFalse(result['releaseCatalogUnchanged'])
        self.assertEqual(result['reviewedReleaseSeeds'], 1)

    def test_protected_row_or_full_column_change_rejected(self):
        for key, value in [('fingerprints', []), ('projectionColumns', {}), ('schemaColumns', []), ('schemaObjects', {})]:
            with self.subTest(key=key):
                old = self.after[key]
                self.after[key] = value
                with self.assertRaises(AssertionError):
                    self.compare('startup')
                self.after[key] = old

    def test_migration_product_version_change_rejected(self):
        self.after['migrationRows'][0]['ProductVersion'] = 'changed'
        with self.assertRaisesRegex(AssertionError, 'ProductVersion'):
            self.compare()

    def test_published_releases_and_items_never_rewritten(self):
        self.add_seed()
        for kind, field in [('releaseRows', 'Title'), ('releaseItems', 'Text')]:
            with self.subTest(kind=kind):
                old = self.after[kind][0][field]
                self.after[kind][0][field] = 'unapproved'
                with self.assertRaisesRegex(AssertionError, 'published/manual'):
                    self.compare('startup')
                self.after[kind][0][field] = old

    def test_unexpected_release_or_changed_item_rejected(self):
        self.add_seed()
        self.after['releaseItems'][-1]['Text'] = 'different'
        with self.assertRaisesRegex(AssertionError, 'content/order'):
            self.compare('startup')

    def test_release_read_markers_and_policy_values_protected(self):
        for field, value in [('releaseSeen', {}), ('newPolicyNonNullCounts', {})]:
            with self.subTest(field=field):
                old = self.after[field]
                self.after[field] = value
                with self.assertRaises(AssertionError):
                    self.compare('startup')
                self.after[field] = old

    def test_no_migration_permission_or_unbound_baseline(self):
        self.plan['expectedMigration'] = 'unapproved'
        with self.assertRaisesRegex(AssertionError, 'Unreviewed migration'):
            self.compare()
        self.plan['expectedMigration'] = None
        self.after['baselineSha256'] = '0'*64
        with self.assertRaisesRegex(AssertionError, 'baseline bytes'):
            self.compare()

    def add_payment_attempt_migration(self):
        delta = json.loads(Path(__file__).with_name('deploy-payment-attempt-delta.json').read_text(encoding='utf-8'))
        owner = 'existing_owner'
        for key in delta:
            if key not in ('columns', 'migrations'):
                self.before['schemaObjects'].setdefault(key, [])
        self.before['schemaObjects']['relations'].append(dict(name='__EFMigrationsHistory', owner=owner))
        self.a_path.write_text(json.dumps(self.before))
        self.after = copy.deepcopy(self.before)
        self.after['utc'] = '2026-10-26T00:01:00+00:00'
        self.after['baselineSha256'] = proof.digest(self.a_path)
        for key, change in delta.items():
            self.assertEqual(change['removed'], [])
            rows = copy.deepcopy(change['added'])
            for row in rows:
                if row.get('owner') == '__migration_owner__':
                    row['owner'] = owner
            if key == 'columns': self.after['schemaColumns'].extend(rows)
            elif key == 'migrations': self.after['migrationRows'].extend(rows)
            else: self.after['schemaObjects'][key].extend(rows)
        self.plan['expectedMigration'] = proof.PAYMENT_ATTEMPT_MIGRATION
        self.after['controls']['migrations'] = sorted(self.before['controls']['migrations'] + [proof.PAYMENT_ATTEMPT_MIGRATION])

    def test_reviewed_additive_migration_is_exact_and_preserves_legacy_history(self):
        self.add_payment_attempt_migration()
        result = self.compare('startup')
        self.assertTrue(result['migrationHistory209Exact'])
        self.assertEqual(len(self.after['migrationRows']), 210)
        self.assertIn('20260521190030_AddTaskContractorPaymentsPostgres', self.after['controls']['migrations'])
        with self.assertRaises(AssertionError):
            self.compare('unchanged')

    def test_reviewed_migration_rejects_unexpected_changes(self):
        self.add_payment_attempt_migration()
        original = copy.deepcopy(self.after)
        mutations = [
            lambda a: a['schemaColumns'][-1].update(type='text'),
            lambda a: a['schemaObjects']['indexes'].pop(),
            lambda a: a['schemaObjects']['relations'][-1].update(owner='other_owner'),
            lambda a: a['migrationRows'][0].update(ProductVersion='tampered'),
            lambda a: a['migrationRows'][-1].update(ProductVersion='tampered'),
            lambda a: a['controls']['migrations'].append('unexpected'),
            lambda a: a['fingerprints'].pop(),
        ]
        for mutate in mutations:
            with self.subTest(mutation=mutate):
                self.after = copy.deepcopy(original)
                mutate(self.after)
                with self.assertRaises(AssertionError):
                    self.compare('startup')

    def add_payment_and_history_migrations(self):
        delta = json.loads(Path(__file__).with_name('deploy-payment-history-delta.json').read_text(encoding='utf-8'))
        owner = 'existing_owner'
        for key in delta:
            if key not in ('columns', 'migrations'):
                self.before['schemaObjects'].setdefault(key, [])
        self.before['schemaObjects']['relations'].append(dict(name='__EFMigrationsHistory', owner=owner))
        self.before['chatProjectionColumns'] = {table: ['Id', 'ExistingValue'] for table in proof.CHAT_TABLES}
        self.before['chatFingerprints'] = [dict(table=table, count=1, hash='b'*32) for table in proof.CHAT_TABLES]
        self.before['chatHistoryNonDefaults'] = None
        self.before['schemaColumns'].extend(dict(table=table, name=name) for table in proof.CHAT_TABLES for name in ['Id', 'ExistingValue'])
        self.a_path.write_text(json.dumps(self.before))
        self.after = copy.deepcopy(self.before)
        self.after['utc'] = '2026-10-26T00:01:00+00:00'
        self.after['baselineSha256'] = proof.digest(self.a_path)
        self.after['chatHistoryNonDefaults'] = 0
        for key, change in delta.items():
            self.assertEqual(change['removed'], [])
            rows = copy.deepcopy(change['added'])
            for row in rows:
                if row.get('owner') == '__migration_owner__':
                    row['owner'] = owner
            if key == 'columns': self.after['schemaColumns'].extend(rows)
            elif key == 'migrations': self.after['migrationRows'].extend(rows)
            else: self.after['schemaObjects'][key].extend(rows)
        self.plan['expectedMigration'] = proof.PAYMENT_AND_HISTORY_MIGRATIONS
        self.after['controls']['migrations'] = sorted(self.before['controls']['migrations'] + [proof.PAYMENT_ATTEMPT_MIGRATION, proof.CHAT_HISTORY_MIGRATION])

    def test_reviewed_pair_preserves_all_chat_and_financial_rows(self):
        self.add_payment_and_history_migrations()
        result = self.compare('startup')
        self.assertTrue(result['migrationHistory209Exact'])
        self.assertEqual(result['protectedChatTables'], 6)
        self.assertEqual(len(self.after['migrationRows']), 211)

    def test_reviewed_pair_checks_unchanged_stopped_baseline_before_startup(self):
        self.add_payment_and_history_migrations()
        self.after = copy.deepcopy(self.before)
        self.after['utc'] = '2026-10-26T00:01:00+00:00'
        self.after['baselineSha256'] = proof.digest(self.a_path)
        self.assertEqual(self.compare('unchanged')['phase'], 'unchanged')
        self.after['chatFingerprints'][1]['hash'] = 'different'
        with self.assertRaisesRegex(AssertionError, 'chat rows'):
            self.compare('unchanged')

    def test_reviewed_pair_rejects_chat_or_schema_changes(self):
        self.add_payment_and_history_migrations()
        original = copy.deepcopy(self.after)
        mutations = [
            lambda a: a['chatFingerprints'][0].update(hash='altered'),
            lambda a: a['chatFingerprints'][0].update(table=proof.CHAT_TABLES[1]),
            lambda a: a['chatProjectionColumns'][proof.CHAT_TABLES[0]].pop(),
            lambda a: a.update(chatHistoryNonDefaults=1),
            lambda a: a['schemaColumns'][-1].update(type='unreviewed-type'),
            lambda a: a['migrationRows'].pop(),
            lambda a: a['controls']['migrations'].append('unexpected'),
        ]
        for mutate in mutations:
            with self.subTest(mutation=mutate):
                self.after = copy.deepcopy(original)
                mutate(self.after)
                with self.assertRaises(AssertionError):
                    self.compare('startup')


class CandidateRowProtectionTests(unittest.TestCase):
    def states(self, migrated=True):
        before = dict(schemaColumns=[dict(table=t, name=n) for t in ['Payments']+proof.SUPPLEMENTAL_TABLES for n in ['Id', 'ExistingValue']],
            projectionColumns={'Payments': ['Id', 'ExistingValue']},
            supplementalProjectionColumns={t: ['Id', 'ExistingValue'] for t in proof.SUPPLEMENTAL_TABLES},
            supplementalFingerprints=[dict(table=t, count=2, hash='a'*32) for t in proof.SUPPLEMENTAL_TABLES],
            candidateDefaultCounts={t: None for t in proof.CANDIDATE_DEFAULTS},
            candidateNewTableCounts={t: None for t in proof.CANDIDATE_NEW_TABLES})
        after = copy.deepcopy(before)
        if migrated:
            after['candidateDefaultCounts'] = {t: 0 for t in proof.CANDIDATE_DEFAULTS}
            after['candidateNewTableCounts'] = {t: 0 for t in proof.CANDIDATE_NEW_TABLES}
        return before, after

    def test_preserves_existing_cash_and_request_rows_and_checks_empty_additions(self):
        proof.compare_candidate_rows(*self.states(), True)
        proof.compare_candidate_rows(*self.states(False), False)

    def test_rejects_changed_cash_or_request_content_count_and_identity(self):
        for index in range(len(proof.SUPPLEMENTAL_TABLES)):
            for field, value in [('hash', 'altered'), ('count', 3), ('table', 'Other')]:
                with self.subTest(index=index, field=field):
                    before, after = self.states()
                    after['supplementalFingerprints'][index][field] = value
                    with self.assertRaisesRegex(AssertionError, 'cash and request rows'):
                        proof.compare_candidate_rows(before, after, True)

    def test_rejects_omitted_baseline_columns_even_if_both_projections_match(self):
        for key in ['projectionColumns', 'supplementalProjectionColumns']:
            before, after = self.states()
            table = next(iter(before[key]))
            before[key][table].pop()
            after[key][table].pop()
            with self.assertRaisesRegex(AssertionError, 'every baseline column'):
                proof.compare_candidate_rows(before, after, True)

    def test_rejects_hidden_scope_changes_and_incomplete_fingerprints(self):
        for mutate in [lambda a: a['supplementalProjectionColumns'].pop('CashOrders'),
                       lambda a: a['supplementalFingerprints'].pop(),
                       lambda a: a['candidateDefaultCounts'].pop('SalesRequests'),
                       lambda a: a['candidateNewTableCounts'].update(UnreviewedTable=0)]:
            before, after = self.states()
            mutate(after)
            with self.assertRaises(AssertionError):
                proof.compare_candidate_rows(before, after, True)

    def test_rejects_unexpected_assignments_and_preexisting_new_state(self):
        for key in ['candidateDefaultCounts', 'candidateNewTableCounts']:
            for table in self.states()[0][key]:
                for value in [1, -1, None, False]:
                    before, after = self.states()
                    after[key][table] = value
                    with self.assertRaisesRegex(AssertionError, 'unexpected data'):
                        proof.compare_candidate_rows(before, after, True)
                before, after = self.states()
                before[key][table] = 0
                with self.assertRaisesRegex(AssertionError, 'pre-migration state'):
                    proof.compare_candidate_rows(before, after, True)

    def test_collector_uses_bounded_readonly_counts_and_detects_partial_schema(self):
        columns = [dict(table=t, name=n) for t, (names, _) in proof.CANDIDATE_DEFAULTS.items() for n in names]
        objects = {'relations': [dict(name=t, kind='r') for t in proof.CANDIDATE_NEW_TABLES]}
        calls = []
        def query(sql):
            self.assertTrue(sql.startswith('SELECT to_json(count(*)) FROM "'))
            self.assertNotIn('UPDATE', sql)
            calls.append(sql)
            return [0]
        defaults, counts = proof.candidate_row_controls(columns, objects, query)
        self.assertEqual(set(defaults), {'Payments', 'CashInventories', 'CashOrders', 'SalesRequests', 'TaskJournalDeadlineChangeRequests', 'TaskJournalItems', 'CourtDocumentSources'})
        self.assertEqual(set(counts), {'BalanceApplicationReceipts', 'CompanyBankAccountBindings', 'PaymentCreateAttempts', 'PaymentOverdueNotificationOutboxes', 'TaskStatusNotificationOutboxes', 'TaskTimeCorrections', 'TaskTimeEntries', 'CaseCourtNotificationOutboxes'})
        self.assertEqual(len(calls), 15)
        self.assertIn('SELECT to_json(count(*)) FROM "Payments" WHERE "OverdueNotificationToken" IS NOT NULL;', calls)
        self.assertIn('SELECT to_json(count(*)) FROM "CourtDocumentSources" WHERE "AcceptedControlsJson" IS NOT NULL;', calls)
        self.assertTrue(all(value == 0 for value in [*defaults.values(), *counts.values()]))
        columns = [c for c in columns if not (c['table'] == 'SalesRequests' and c['name'] == 'ServiceInvoiceId')]
        with self.assertRaisesRegex(AssertionError, 'Incomplete reviewed candidate columns'):
            proof.candidate_row_controls(columns, objects, query)

    def test_collector_does_not_query_absent_new_columns_or_tables(self):
        def query(_):
            self.fail('The unchanged baseline must not query absent additions')
        defaults, counts = proof.candidate_row_controls([], {'relations': []}, query)
        self.assertTrue(all(value is None for value in [*defaults.values(), *counts.values()]))


class ForeignKeyTriggerIdentityTests(unittest.TestCase):
    def trigger(self, oid=123):
        name = 'RI_ConstraintTrigger_a_'+str(oid)
        return dict(table='Parent', name=name, definition='CREATE CONSTRAINT TRIGGER "'+name+'" AFTER DELETE ON "Parent" FROM "Child" NOT DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION "RI_FKey_noaction_del"()',
            enabled='O', internal=True, constraintName='FK_Child_Parent_ParentId', constraintType='f', constraintTable='Child',
            constraintReferencedTable='Parent', constraintDefinition='FOREIGN KEY ("ParentId") REFERENCES "Parent"("Id")')

    def test_only_cluster_local_oid_is_normalized(self):
        before = self.trigger()
        result = proof.stable_added_trigger(before)
        self.assertEqual(result, proof.stable_added_trigger(self.trigger(987654321)))
        self.assertEqual(before, self.trigger(), 'Normalization must not mutate the immutable observation')
        self.assertEqual(set(result), set(before))
        self.assertEqual({k: v for k, v in result.items() if k not in ['name', 'definition']},
                         {k: v for k, v in before.items() if k not in ['name', 'definition']})

    def test_different_binding_action_direction_or_enabled_state_never_compares_equal(self):
        original = self.trigger()
        expected = proof.stable_added_trigger(original)
        for key, value in [('table', 'OtherParent'), ('enabled', 'D'), ('internal', False), ('constraintName', 'OtherFK'),
                           ('constraintType', 'c'), ('constraintTable', 'OtherChild'), ('constraintReferencedTable', 'OtherParent'),
                           ('constraintDefinition', 'FOREIGN KEY ("OtherParentId") REFERENCES "Parent"("Id")'),
                           ('definition', original['definition'].replace('RI_FKey_noaction_del', 'RI_FKey_cascade_del'))]:
            with self.subTest(key=key):
                changed = {**original, key: value}
                self.assertNotEqual(expected, proof.stable_added_trigger(changed))

    def test_user_trigger_with_system_looking_name_is_not_normalized(self):
        user = {**self.trigger(), 'internal': False}
        self.assertEqual(proof.stable_added_trigger(user), user)
        self.assertNotEqual(proof.stable_added_trigger(user), proof.stable_added_trigger({**self.trigger(999), 'internal': False}))

    def test_missing_binding_malformed_name_or_mismatched_body_is_rejected(self):
        original = self.trigger()
        mutations = [('name', 'UserTrigger'), ('name', 'RI_ConstraintTrigger_a_0'),
                     ('definition', original['definition'].replace('123', '124'))]
        mutations += [(key, None) for key in ['constraintName', 'constraintTable', 'constraintReferencedTable', 'constraintDefinition']]
        for key, value in mutations:
            with self.subTest(key=key, value=value):
                with self.assertRaises(AssertionError):
                    proof.stable_added_trigger({**original, key: value})


class ReviewedCandidateAdmissionTests(unittest.TestCase):
    def test_complete_candidate_plan_is_pinned_before_database_proofs(self):
        plan = json.loads(Path(__file__).with_name('deployment-baseline.json').read_text(encoding='utf-8'))
        expected = proof.reviewed_candidate()['migrationIds']
        self.assertEqual(proof.validate_candidate_plan(plan), expected)
        for mutate in [lambda p: p.update(previousRevision='b'*40),
                       lambda p: p.update(expectedReleaseCatalogSha256='c'*64),
                       lambda p: p['expectedReleaseSeeds'].pop(),
                       lambda p: p['expectedReleaseSeeds'].reverse(),
                       lambda p: p['expectedReleaseSeeds'][0].update(isActive=False),
                       lambda p: p['expectedReleaseSeeds'][0]['items'][0].update(text='unreviewed')]:
            changed = copy.deepcopy(plan)
            mutate(changed)
            with self.assertRaises(AssertionError):
                proof.validate_candidate_plan(changed)

    def test_review_pins_contents_across_line_endings_and_rejects_changed_approval(self):
        review = proof.reviewed_candidate()
        with tempfile.TemporaryDirectory(prefix='pp-candidate-review-') as directory:
            path = Path(directory)/'deploy-roadmap-candidate-review.json'
            path.write_bytes((json.dumps(review, indent=2)+'\n').replace('\n', '\r\n').encode())
            with patch.object(proof, '__file__', str(Path(directory)/'deploy-db-proof.py')):
                self.assertEqual(proof.reviewed_candidate(), review)
                review['releaseSeedsCount'] += 1
                path.write_text(json.dumps(review), encoding='utf-8')
                with self.assertRaisesRegex(AssertionError, 'admission changed'):
                    proof.reviewed_candidate()

    def test_only_the_complete_ordered_reviewed_chain_is_admitted(self):
        ids = proof.reviewed_candidate()['migrationIds']
        self.assertEqual(proof.reviewed_migration_ids('+'.join(ids)), ids)
        self.assertEqual(len(ids), 18)
        for changed in [ids[:11], ids[:-1], ids+['unexpected'], list(reversed(ids)), [ids[0]+'_unexpected', *ids[1:]]]:
            with self.subTest(changed=changed):
                with self.assertRaisesRegex(AssertionError, 'Unreviewed migration'):
                    proof.reviewed_migration_ids('+'.join(changed))

    def test_reviewed_schema_is_exact_and_portable_across_generated_fk_oids(self):
        review = proof.reviewed_candidate()
        delta = json.loads(Path(__file__).with_name('deploy-roadmap-candidate-delta.json').read_text(encoding='utf-8'))
        self.assertEqual(hashlib.sha256(proof.canonical(delta).encode()).hexdigest(), review['schemaDeltaSha256'])
        self.assertTrue(all(not change['removed'] for change in delta.values()))
        self.assertEqual(sorted(row['MigrationId'] for row in delta['migrations']['added']), review['migrationIds'])
        before = dict(schemaColumns=[], migrationRows=[], schemaObjects={key: [] for key in delta if key not in ['columns', 'migrations']})
        before['schemaObjects']['relations'].append(dict(name='__EFMigrationsHistory', owner='fixture_owner'))
        after = copy.deepcopy(before)
        for key, change in delta.items():
            rows = copy.deepcopy(change['added'])
            for index, row in enumerate(rows):
                if 'owner' in row:
                    self.assertEqual(row['owner'], '__migration_owner__')
                    row['owner'] = 'fixture_owner'
                if key == 'triggers':
                    name = row['name']
                    direction = name.removeprefix('__internal_fk_trigger_').removesuffix('__')
                    row['name'] = 'RI_ConstraintTrigger_'+direction+'_'+str(1000+index)
                    row['definition'] = row['definition'].replace('"'+name+'"', '"'+row['name']+'"', 1)
            if key == 'columns': after['schemaColumns'] = rows
            elif key == 'migrations': after['migrationRows'] = rows
            else: after['schemaObjects'][key].extend(rows)
        proof.compare_payment_attempt_schema(before, after, review['schemaDeltaSha256'])
        bad = copy.deepcopy(after)
        bad['schemaObjects']['triggers'][0]['constraintName'] = 'unreviewed'
        with self.assertRaisesRegex(AssertionError, 'schema or history delta'):
            proof.compare_payment_attempt_schema(before, bad, review['schemaDeltaSha256'])



class UnifiedRowProtectionTests(unittest.TestCase):
    def test_rejects_existing_row_changes_and_unexpected_new_data(self):
        tables = proof.UNIFIED_EXISTING_TABLES
        baseline = {
            'schemaColumns': [{'table': table, 'name': 'Id'} for table in tables],
            'unifiedProjectionColumns': {table: ['Id'] for table in tables},
            'unifiedFingerprints': [{'table': table, 'count': 1, 'hash': 'a'*32} for table in tables],
            'unifiedNewTableCounts': {'ContractTerminationProcesses': None},
            'unifiedNewColumnCounts': {'MaxOutboxMessages.OverduePaymentId': None},
        }
        delta = {
            'relations': {'added': [{'kind': 'r', 'name': 'ContractTerminationProcesses'}], 'removed': []},
            'columns': {'added': [{'table': 'MaxOutboxMessages', 'name': 'OverduePaymentId'}], 'removed': []},
        }
        started = copy.deepcopy(baseline)
        started['unifiedNewTableCounts']['ContractTerminationProcesses'] = 0
        started['unifiedNewColumnCounts']['MaxOutboxMessages.OverduePaymentId'] = 0
        proof.compare_unified_rows(baseline, baseline, delta, False)
        proof.compare_unified_rows(baseline, started, delta, True)
        for mutate in [
            lambda state: state['unifiedFingerprints'][0].update(hash='b'*32),
            lambda state: state['unifiedNewTableCounts'].update(ContractTerminationProcesses=1),
            lambda state: state['unifiedNewColumnCounts'].update({'MaxOutboxMessages.OverduePaymentId': 1}),
        ]:
            altered = copy.deepcopy(started)
            mutate(altered)
            with self.assertRaises(AssertionError):
                proof.compare_unified_rows(baseline, altered, delta, True)


class AnnualActAdmissionTests(unittest.TestCase):
    compare = DatabaseProofTests.compare

    def setUp(self):
        DatabaseProofTests.setUp(self)
        self.plan = json.loads(Path(__file__).with_name('deployment-baseline-act-annual.json').read_text(encoding='utf-8'))
        self.assertEqual(self.plan['expectedMigration'], proof.ACT_ANNUAL_MIGRATION)
        self.assertEqual(len(self.plan['expectedReleaseSeeds']), 29)
        self.before['utc'] = '2026-11-13T00:00:00+00:00'
        self.before['controls']['migrations'] = self.plan['expectedBaselineMigrations']
        self.before['migrationRows'] = self.plan['expectedBaselineMigrationRows']
        self.before['chatHistoryNonDefaults'] = 2
        for prefix, tables in [('chat', proof.CHAT_TABLES), ('supplemental', proof.SUPPLEMENTAL_TABLES)]:
            self.before[prefix + 'ProjectionColumns'] = {table: ['Id'] for table in tables}
            self.before[prefix + 'Fingerprints'] = [dict(table=table, count=1, hash='b'*32) for table in tables]
            self.before['schemaColumns'].extend(dict(table=table, name='Id') for table in tables)
        self.before['schemaColumns'].extend(dict(table=table, name='Id')
            for table in self.before['projectionColumns'] if table not in proof.POLICY_TABLES)
        self.delta = json.loads(Path(__file__).with_name('deploy-act-annual-delta.json').read_text(encoding='utf-8'))
        self.before['schemaObjects'] = {name: [] for name in self.delta if name not in ['columns', 'migrations']}
        self.before['schemaObjects']['relations'] = [dict(name='__EFMigrationsHistory', owner='fixture_owner')]
        self.before['actAnnualNewTableCounts'] = {table: None for table in proof.ACT_ANNUAL_NEW_TABLES}
        self.a_path.write_text(json.dumps(self.before))
        self.after = copy.deepcopy(self.before)
        self.after['utc'] = '2026-11-13T00:01:00+00:00'
        self.after['baselineSha256'] = proof.digest(self.a_path)
        for name, change in self.delta.items():
            self.assertFalse(change['removed'])
            added = copy.deepcopy(change['added'])
            for row in added:
                if 'owner' in row:
                    self.assertEqual(row['owner'], '__migration_owner__')
                    row['owner'] = 'fixture_owner'
            if name == 'columns':
                self.after['schemaColumns'].extend(added)
            elif name == 'migrations':
                self.after['migrationRows'].extend(added)
            else:
                self.after['schemaObjects'][name].extend(added)
        self.after['controls']['migrations'] = sorted(self.plan['expectedBaselineMigrations'] + [proof.ACT_ANNUAL_MIGRATION])
        self.after['actAnnualNewTableCounts'] = {table: 0 for table in proof.ACT_ANNUAL_NEW_TABLES}
        next_item_id = 2
        for release_id, seed in enumerate(self.plan['expectedReleaseSeeds'], start=2):
            self.after['releaseRows'].append(dict(Id=release_id, ReleaseId=seed['releaseId'], Version=seed['version'],
                ReleasedAt=seed['releasedAt'], Title=seed['title'], Summary=seed['summary'], IsActive=True,
                Source=seed.get('source', 'agent'), CreatedAt='2026-11-13T00:00:30+00:00', UpdatedAt='2026-11-13T00:00:30+00:00',
                CreatedByUserId=None, CreatedByUserName=None, UpdatedByUserId=None, UpdatedByUserName=None))
            for order, item in enumerate(seed['items']):
                self.after['releaseItems'].append(dict(Id=next_item_id, AppReleaseId=release_id,
                    Type=item['type'], Text=item['text'], SortOrder=order))
                next_item_id += 1

    def test_exact_annual_startup_preserves_installed_227_and_all_protected_rows(self):
        result = self.compare('startup')
        self.assertEqual(result['migrationBaselineCount'], 227)
        self.assertEqual(result['protectedTables'], 16)
        self.assertEqual(result['protectedChatTables'], 6)
        self.assertEqual(result['protectedSupplementalTables'], 4)
        self.assertEqual(result['reviewedReleaseSeeds'], 29)
        self.assertTrue(result['allColumnsAndRowsExact'])

    def test_legacy_227_receipt_does_not_need_an_annual_projection(self):
        self.assertEqual(len(self.before['migrationRows']), 227)
        self.assertNotIn('actAnnualProjectionColumns', self.before)
        for current in (self.before, self.after):
            with self.subTest(migrations=len(current['migrationRows'])):
                self.assertEqual(proof.act_annual_projection(current['schemaColumns'],
                    current['actAnnualNewTableCounts'], current['migrationRows'], self.before), {})

    def test_stopped_boundary_keeps_schema_history_and_empty_absence_exact(self):
        self.after = copy.deepcopy(self.before)
        self.after['utc'] = '2026-11-13T00:00:30+00:00'
        self.after['baselineSha256'] = proof.digest(self.a_path)
        self.compare('unchanged')
        self.after['actAnnualNewTableCounts']['ActCreateReceipts'] = 0
        with self.assertRaises(AssertionError):
            self.compare('unchanged')

    def test_rejects_any_financial_chat_cash_history_or_schema_mutation(self):
        original = copy.deepcopy(self.after)
        mutations = [lambda state: state['fingerprints'][0].update(hash='changed'),
                     lambda state: state['chatFingerprints'][0].update(hash='changed'),
                     lambda state: state['supplementalFingerprints'][0].update(count=2),
                     lambda state: state.update(chatHistoryNonDefaults=3),
                     lambda state: state['schemaObjects']['indexes'][-1].update(definition='unreviewed'),
                     lambda state: state['migrationRows'][0].update(ProductVersion='unreviewed')]
        for mutate in mutations:
            with self.subTest(mutation=mutate):
                self.after = copy.deepcopy(original)
                mutate(self.after)
                with self.assertRaises(AssertionError):
                    self.compare('startup')

    def test_rejects_nonempty_missing_boolean_or_extra_new_table_controls(self):
        original = copy.deepcopy(self.after)
        for table in proof.ACT_ANNUAL_NEW_TABLES:
            for value in [1, True, None]:
                with self.subTest(table=table, value=value):
                    self.after = copy.deepcopy(original)
                    self.after['actAnnualNewTableCounts'][table] = value
                    with self.assertRaises(AssertionError):
                        self.compare('startup')
        for mutate in [lambda controls: controls.pop('ActCreateReceipts'),
                       lambda controls: controls.update(UnreviewedTable=0)]:
            self.after = copy.deepcopy(original)
            mutate(self.after['actAnnualNewTableCounts'])
            with self.assertRaises(AssertionError):
                self.compare('startup')

    def test_rejects_changed_annual_plan_release_seed_or_previous_baseline(self):
        original = copy.deepcopy(self.plan)
        mutations = [lambda plan: plan.update(previousRevision='b'*40),
                     lambda plan: plan.update(expectedMigration=None),
                     lambda plan: plan['expectedReleaseSeeds'].pop(),
                     lambda plan: plan['expectedReleaseSeeds'].reverse(),
                     lambda plan: plan['expectedReleaseSeeds'][0].update(isActive=False),
                     lambda plan: plan['expectedReleaseSeeds'][0]['items'][0].update(text='unreviewed')]
        for mutate in mutations:
            self.plan = copy.deepcopy(original)
            mutate(self.plan)
            with self.assertRaises(AssertionError):
                self.compare('startup')

    def test_postgresql18_native_not_null_scope_matches_all_seven_required_columns(self):
        required = {
            ('ActAnnualNumberCounters', 'Year'),
            ('ActAnnualNumberCounters', 'LastNumber'),
            ('ActCreateReceipts', 'ActorUserId'),
            ('ActCreateReceipts', 'UploadKey'),
            ('ActCreateReceipts', 'ActId'),
            ('ActCreateReceipts', 'CommandSha256'),
            ('ActCreateReceipts', 'Operation'),
        }
        columns = {(row['table'], row['name']) for row in self.delta['columns']['added']
                   if row['table'] in proof.ACT_ANNUAL_NEW_TABLES and not row['nullable']}
        self.assertEqual(columns, required)
        native = [row for row in self.delta['constraints']['added']
                  if row['definition'].startswith('NOT NULL ')]
        self.assertEqual(len(native), len(required))
        actual = set()
        for row in native:
            column = row['definition'].removeprefix('NOT NULL "').removesuffix('"')
            actual.add((row['table'], column))
            self.assertEqual(row['name'], row['table'] + '_' + column + '_not_null')
            self.assertIs(row['validated'], True)
            self.assertIs(row['deferrable'], False)
            self.assertIs(row['deferred'], False)
        self.assertEqual(actual, required)

    def test_rejects_every_missing_or_modified_native_not_null_constraint(self):
        original = copy.deepcopy(self.after)
        native = [row for row in self.delta['constraints']['added']
                  if row['definition'].startswith('NOT NULL ')]
        self.assertEqual(len(native), 7)
        mutations = [('name', 'unreviewed'), ('table', 'Invoices'),
                     ('definition', 'NOT NULL "Unreviewed"'), ('validated', False),
                     ('deferrable', True), ('deferred', True)]
        for expected in native:
            for field, value in [('remove', None)] + mutations:
                with self.subTest(constraint=expected['name'], mutation=field):
                    self.after = copy.deepcopy(original)
                    rows = self.after['schemaObjects']['constraints']
                    row = next(item for item in rows
                               if item['table'] == expected['table'] and item['name'] == expected['name'])
                    if field == 'remove':
                        rows.remove(row)
                    else:
                        row[field] = value
                    with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema or history delta'):
                        self.compare('startup')
        self.after = copy.deepcopy(original)
        extra = copy.deepcopy(native[0])
        extra['name'] = 'unreviewed_extra_not_null'
        self.after['schemaObjects']['constraints'].append(extra)
        with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema or history delta'):
            self.compare('startup')

    def test_new_table_collector_is_readonly_and_avoids_absent_relations(self):
        def absent_query(sql):
            self.fail('The collector queried an absent annual-act table.')
        self.assertEqual(proof.act_annual_row_controls({'relations': []}, absent_query),
                         {table: None for table in proof.ACT_ANNUAL_NEW_TABLES})
        calls = []
        def present_query(sql):
            calls.append(sql)
            return [0]
        relations = [dict(name=table, kind='r') for table in proof.ACT_ANNUAL_NEW_TABLES]
        self.assertEqual(proof.act_annual_row_controls({'relations': relations}, present_query),
                         {table: 0 for table in proof.ACT_ANNUAL_NEW_TABLES})
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(sql.startswith('SELECT to_json(count(*)) FROM "') for sql in calls))


class AndreyPostgres18Tests(unittest.TestCase):
    def test_postgres18_replays_only_the_exact_additional_constraint(self):
        review = proof.reviewed_unified('+' + proof.ANDREY_LAST_MIGRATION)
        migrations = '+'.join(review['migrationIds'])
        delta = proof.reviewed_unified_delta(review)
        before = dict(schemaColumns=[], migrationRows=[], schemaObjects={
            key: [] for key in delta if key not in ['columns', 'migrations']
        })
        before['schemaObjects']['relations'].append(dict(name='__EFMigrationsHistory', owner='test_role'))
        after = copy.deepcopy(before)
        after.update(schemaColumns=delta['columns']['added'], migrationRows=delta['migrations']['added'])
        for key in after['schemaObjects']:
            for index, row in enumerate(delta[key]['added'], start=1):
                item = dict(row)
                if 'owner' in item:
                    item['owner'] = 'test_role'
                if key == 'triggers' and item['name'].startswith('__internal_fk_trigger_'):
                    name = 'RI_ConstraintTrigger_' + item['name'][-3] + '_' + str(index)
                    item['definition'] = item['definition'].replace(item['name'], name)
                    item['name'] = name
                after['schemaObjects'][key].append(item)
        old_digest = proof.unified_schema_digest(migrations, 170006)
        new_digest = proof.unified_schema_digest(migrations, 180006)
        proof.compare_payment_attempt_schema(before, after, old_digest)
        with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema'):
            proof.compare_payment_attempt_schema(before, after, new_digest)

        constraint = dict(table='TaskJournalParticipants', name='TaskJournalParticipants_IsObserverSubscription_not_null',
                          definition='NOT NULL "IsObserverSubscription"', validated=True, deferrable=False, deferred=False)
        after['schemaObjects']['constraints'].append(constraint)
        proof.compare_payment_attempt_schema(before, after, new_digest)
        with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema'):
            proof.compare_payment_attempt_schema(before, after, old_digest)

        for field, value in [('name', 'other_not_null'), ('table', 'Invoices'), ('definition', 'NOT NULL "Other"'),
                             ('validated', False), ('deferrable', True), ('deferred', True)]:
            with self.subTest(field=field):
                changed = copy.deepcopy(after)
                changed['schemaObjects']['constraints'][-1][field] = value
                with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema'):
                    proof.compare_payment_attempt_schema(before, changed, new_digest)
        extra = copy.deepcopy(after)
        extra['schemaObjects']['constraints'].append(dict(constraint))
        with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema'):
            proof.compare_payment_attempt_schema(before, extra, new_digest)
        changed = copy.deepcopy(after)
        column = next(row for row in changed['schemaColumns'] if row['table'] == constraint['table']
                      and row['name'] == 'IsObserverSubscription')
        column['nullable'] = True
        with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema'):
            proof.compare_payment_attempt_schema(before, changed, new_digest)

class InstalledAndreyTests(unittest.TestCase):
    compare = DatabaseProofTests.compare
    refresh_proof_pair = DatabaseProofTests.refresh_proof_pair
    add_seed = DatabaseProofTests.add_seed

    def setUp(self):
        DatabaseProofTests.setUp(self)
        DatabaseProofTests.configure_installed_catalog(self, annual=True)
        self.plan = proof.read_json(Path(__file__).with_name('deployment-baseline-andrey-installed.json'))
        self.before.update(migrationRows=self.plan['expectedBaselineMigrationRows'], serverVersionNum=180006)
        self.before['controls']['migrations'] = self.plan['expectedBaselineMigrations']
        self.before['schemaObjects']['relations'] = [dict(name='__EFMigrationsHistory', owner='test_role')]
        delta = proof.reviewed_unified_delta(proof.reviewed_unified('+'+proof.ANDREY_LAST_MIGRATION))
        tables = sorted(set(proof.unified_existing_tables(delta)+proof.unified_new_tables(delta)))
        self.before['unifiedProjectionColumns'] = {table: ['Id'] for table in tables}
        self.before['unifiedFingerprints'] = [dict(table=table, count=1, hash='e'*32) for table in tables]
        installed_columns = {row['table'] for row in self.before['schemaColumns']}
        self.before['schemaColumns'].extend(dict(table=table, name='Id') for table in tables if table not in installed_columns)
        schema = [self.before['schemaColumns'],self.before['schemaObjects']]
        patcher = patch.object(proof, 'ANDREY_INSTALLED_SCHEMA_SHA256', hashlib.sha256(proof.canonical(schema).encode()).hexdigest())
        patcher.start()
        self.addCleanup(patcher.stop)
        self.refresh_proof_pair()

    def test_installed_catalog_and_migration_history_are_unchanged_before_startup(self):
        self.assertEqual(proof.validate_candidate_plan(self.plan), [])
        result = self.compare('unchanged')
        self.assertEqual(result['migrationBaselineCount'], 267)
        self.assertTrue(result['releaseCatalogUnchanged'])

    def test_rejects_changes_even_when_both_schema_observations_contain_them(self):
        for mutate in [lambda state: state['schemaObjects']['constraints'].pop(),
                       lambda state: state['schemaObjects']['constraints'].append('extra'),
                       lambda state: state['schemaObjects']['relations'][0].update(owner='other_role')]:
            original = copy.deepcopy(self.before)
            mutate(self.before)
            self.refresh_proof_pair()
            with self.assertRaisesRegex(AssertionError, 'Installed Andrey schema or ownership differs'):
                self.compare('startup')
            self.before = original

    def test_rejects_schema_permissions_data_or_catalog_changes_between_boundaries(self):
        for mutate, error in [
            (lambda state: state['schemaObjects'].update(policies=[{'roles':['other_role']}]), 'Unexpected schema mutation'),
            (lambda state: state['schemaObjects']['relations'][0].update(owner='other_role'), 'Unexpected schema mutation'),
            (lambda state: state.update(serverVersionNum=180007), 'version changed'),
            (lambda state: state['unifiedFingerprints'][0].update(hash='f'*32), 'rows changed|outbox changed'),
            (lambda state: state['fingerprints'][0].update(hash='f'*32), 'Protected rows'),
            (lambda state: state['releaseRows'][0].update(Title='Changed'), 'Previously published/manual release row changed'),
            (lambda state: state['migrationRows'][-1].update(ProductVersion='unexpected'), 'Migration history'),
        ]:
            with self.subTest(error=error):
                self.refresh_proof_pair()
                self.add_seed(self.plan['expectedReleaseSeeds'][0])
                mutate(self.after)
                with self.assertRaisesRegex(AssertionError, error):
                    self.compare('startup')

    def test_only_the_exact_follow_up_release_is_accepted_at_startup(self):
        seed, = self.plan['expectedReleaseSeeds']
        self.assertEqual((seed['releaseId'], seed['version']), ('2026-12-04-crm-follow-up', '1.14.966'))
        self.assertEqual(len(seed['items']), 7)
        self.assertEqual(seed['items'][5], {
            'type': 'fixed',
            'text': 'Оплату со способом «Безналичная оплата» CRM учитывает в банковском журнале. '
                    'Кассовый ордер формируется для наличных платежей.',
        })
        with self.assertRaisesRegex(AssertionError, 'Unexpected release insertion/removal'):
            self.compare('startup')
        self.add_seed(seed)
        result = self.compare('startup')
        self.assertEqual(result['reviewedReleaseSeeds'], 1)
        self.assertEqual(result['migrationBaselineCount'], 267)
        self.assertFalse(result['releaseCatalogUnchanged'])
        with self.assertRaisesRegex(AssertionError, 'Release catalog changed before startup'):
            self.compare('unchanged')
        original = copy.deepcopy(self.after)
        for mutate, error in [
            (lambda state: state['releaseItems'][6].update(Text='Unreviewed text'), 'New release item content/order differs'),
            (lambda state: state['releaseItems'][1].update(SortOrder=1), 'New release item content/order differs'),
            (lambda state: state['releaseItems'][0].update(Text='Changed published item'), 'Previously published/manual release items changed'),
            (lambda state: state['releaseRows'].append(dict(Id=3, ReleaseId='unreviewed')), 'Unexpected release insertion/removal'),
        ]:
            with self.subTest(error=error):
                self.after = copy.deepcopy(original)
                mutate(self.after)
                with self.assertRaisesRegex(AssertionError, error):
                    self.compare('startup')
        self.after = original
        self.plan['expectedReleaseSeeds'][0]['items'][0]['text'] = 'Unreviewed approval'
        with self.assertRaisesRegex(AssertionError, 'Reviewed installed Andrey baseline differs'):
            self.compare('startup')


    def test_release_968_requires_the_exact_installed_967_baseline_and_seed(self):
        self.plan = proof.read_json(Path(__file__).with_name('deployment-baseline-1.14.967-installed.json'))
        self.assertEqual(proof.validate_candidate_plan(self.plan), [])
        seed, = self.plan['expectedReleaseSeeds']
        self.assertEqual((seed['version'], len(seed['items'])), ('1.14.968', 1))
        self.assertTrue(self.compare('unchanged')['releaseCatalogUnchanged'])
        with self.assertRaisesRegex(AssertionError, 'Unexpected release insertion/removal'):
            self.compare('startup')
        self.add_seed(seed)
        self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], 1)

        original = self.plan
        for key in ('expectedPreviousApiSha256', 'expectedPreviousMigrationsSha256', 'expectedReleaseCatalogSha256'):
            with self.subTest(key=key):
                self.plan = {**original, key: 'b'*64}
                with self.assertRaisesRegex(AssertionError, 'Reviewed installed Andrey baseline differs'):
                    self.compare('startup')

    def test_release_969_preserves_the_installed_968_scope_and_allows_only_its_seed(self):
        self.plan = proof.read_json(Path(__file__).with_name('deployment-baseline-1.14.968-installed.json'))
        self.assertEqual(proof.validate_candidate_plan(self.plan), [])
        seed, = self.plan['expectedReleaseSeeds']
        self.assertEqual((seed['releaseId'], seed['version'], len(seed['items'])),
                         ('2026-12-05-task-review-counters-login', '1.14.969', 3))
        unchanged = self.compare('unchanged')
        self.assertEqual(unchanged['protectedTables'], 16)
        self.assertEqual(unchanged['migrationBaselineCount'], 267)
        self.assertTrue(unchanged['releaseCatalogUnchanged'])
        with self.assertRaisesRegex(AssertionError, 'Unexpected release insertion/removal'):
            self.compare('startup')
        self.add_seed(seed)
        self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], 1)
        self.after['fingerprints'][0]['hash'] = 'f' * 32
        with self.assertRaisesRegex(AssertionError, 'Protected rows'):
            self.compare('startup')

    def test_release_970_preserves_the_installed_969_scope_and_allows_only_its_seed(self):
        self.check_reviewed_release_seed('1.14.969', '2026-12-06-task-billing-wizard', '1.14.970', 3)

    def test_release_971_preserves_the_installed_970_scope_and_allows_only_its_seed(self):
        self.check_reviewed_release_seed('1.14.970', '2026-12-07-task-header-max-overdue', '1.14.971', 2)

    def test_release_972_preserves_the_installed_971_scope_and_allows_only_its_seed(self):
        self.check_reviewed_release_seed('1.14.971', '2026-12-07-invoice-installment-task-actions', '1.14.972', 4)

    def configure_case_schema(self, filename, revision):
        self.plan = proof.read_json(Path(__file__).with_name(filename))
        self.assertEqual(proof.validate_candidate_plan(self.plan), [])
        self.assertEqual(self.plan['previousRevision'], revision)
        self.before['migrationRows'] = self.plan['expectedBaselineMigrationRows']
        self.before['controls']['migrations'] = self.plan['expectedBaselineMigrations']
        delta = proof.reviewed_unified_delta(proof.reviewed_unified(proof.CASE_WORKFLOW_MIGRATIONS))
        tables = proof.installed_unified_tables(delta)
        self.assertTrue(set(self.before['unifiedProjectionColumns']).issubset(tables))
        self.assertTrue({'TaskDeletionSmsIntents', 'ContractTerminationRefundDetailsRequests', 'CaseJournalEntries',
                         'CaseJournalRevisions', 'CaseYandexFolderBindings', 'ClientCases'}.issubset(tables))
        for table in set(tables) - set(self.before['unifiedProjectionColumns']):
            columns = [c['name'] for c in self.before['schemaColumns'] if c['table'] == table]
            if not columns:
                self.before['schemaColumns'].append(dict(table=table, name='Id'))
            self.before['unifiedProjectionColumns'][table] = columns or ['Id']
            self.before['unifiedFingerprints'].append(dict(table=table, count=3, hash='e'*32))
        self.refresh_proof_pair()
        with self.assertRaisesRegex(AssertionError, 'schema or ownership differs'):
            self.compare('startup')
        schema = [self.before['schemaColumns'], self.before['schemaObjects']]
        return patch.object(proof, 'CASE_INSTALLED_SCHEMA_SHA256', hashlib.sha256(proof.canonical(schema).encode()).hexdigest())

    def test_audited_976_accepts_only_the_977_seed_and_preserves_all_case_tables(self):
        self.check_case_catalog('1.14.976-2546aa67f', proof.AUDIT_INSTALLED_REVISION, '1.14.977', 8)

    def test_installed_977_accepts_only_the_978_seed_and_preserves_all_case_tables(self):
        self.check_case_catalog('1.14.977', proof.CRM_INSTALLED_REVISION, '1.14.978', 7)

    def check_case_catalog(self, installed, revision, version, item_count):
        with self.configure_case_schema(f'deployment-baseline-{installed}-installed.json', revision):
            self.assertEqual(self.compare('unchanged')['migrationBaselineCount'], 273)
            seed, = self.plan['expectedReleaseSeeds']
            self.assertEqual((seed['version'], len(seed['items'])), (version, item_count))
            with self.assertRaisesRegex(AssertionError, 'Unexpected release insertion/removal'):
                self.compare('startup')
            self.add_seed(seed)
            self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], 1)
            with self.assertRaisesRegex(AssertionError, 'Release catalog changed before startup'):
                self.compare('unchanged')
            next(r for r in self.after['unifiedFingerprints'] if r['table']=='CaseJournalEntries')['hash'] = 'b'*32
            with self.assertRaisesRegex(AssertionError, 'outbox changed'):
                self.compare('startup')

    def test_installed_976_preserves_the_complete_workflow_and_rejects_replay(self):
        with self.configure_case_schema('deployment-baseline-1.14.976-installed.json', proof.CASE_INSTALLED_REVISION):
            delta = proof.reviewed_unified_delta(proof.reviewed_unified(proof.CASE_WORKFLOW_MIGRATIONS))
            self.assertEqual(self.compare('unchanged')['migrationBaselineCount'], 273)
            result = self.compare('startup')
            self.assertTrue(result['releaseCatalogUnchanged'])
            self.assertEqual(result['reviewedReleaseSeeds'], 0)
            for table in proof.unified_new_tables(delta):
                self.refresh_proof_pair()
                next(r for r in self.after['unifiedFingerprints'] if r['table']==table)['hash'] = 'b'*32
                with self.assertRaisesRegex(AssertionError, 'outbox changed'):
                    self.compare('startup')
            self.refresh_proof_pair()
            self.after['migrationRows'][-1]['ProductVersion'] = '0.0.1'
            with self.assertRaisesRegex(AssertionError, 'Migration history'):
                self.compare('startup')
            self.refresh_proof_pair()
            self.after['releaseRows'].append(dict(ReleaseId='replay'))
            with self.assertRaisesRegex(AssertionError, 'Release catalog changed'):
                self.compare('startup')

    def test_case_workflow_checks_full_upgrade_and_rejects_data_or_schema_drift(self):
        self.plan = proof.read_json(Path(__file__).with_name('deployment-baseline-case-workflow.json'))
        ids = proof.validate_candidate_plan(self.plan)
        self.assertEqual(ids, proof.CASE_WORKFLOW_MIGRATIONS.split('+'))
        delta = proof.reviewed_unified_delta(proof.reviewed_unified(self.plan['expectedMigration']))
        self.assertFalse(any(change['removed'] for change in delta.values()))
        tables = proof.unified_existing_tables(delta)
        self.assertTrue(set(self.before['unifiedProjectionColumns']).issubset(tables))
        for table in set(tables) - set(self.before['unifiedProjectionColumns']):
            existing = [column['name'] for column in self.before['schemaColumns'] if column['table'] == table]
            if not existing:
                self.before['schemaColumns'].append(dict(table=table, name='Id'))
            self.before['unifiedProjectionColumns'][table] = existing or ['Id']
            self.before['unifiedFingerprints'].append(dict(table=table, count=1, hash='e'*32))
        self.assertEqual(self.before['unifiedProjectionColumns']['InternalChatMessages'],
                         self.before['chatProjectionColumns']['InternalChatMessages'])
        self.assertEqual(proof.unified_added_columns(delta),
                         [('StorageCapacityReservations', 'SignatureSnapshotAttemptHash'), ('InternalChatMessages', 'CaseIdAtPublication')])
        self.before['unifiedNewColumnCounts'] = {'InternalChatMessages.CaseIdAtPublication': None,
                                                  'StorageCapacityReservations.SignatureSnapshotAttemptHash': None}
        self.before['unifiedNewTableCounts'] = dict.fromkeys(proof.unified_new_tables(delta))
        self.assertEqual(set(self.before['unifiedNewTableCounts']),
                         {'CaseJournalEntries', 'CaseJournalRevisions', 'CaseYandexFolderBindings', 'TaskDeletionSmsIntents',
                          'ContractTerminationRefundDetailsRequests'})
        self.assertTrue({'TaskJournalItems', 'ContractTerminationProcesses',
                         'ContractTerminationReconciliationVersions', 'ClientCaseDocuments'}.issubset(tables))
        for name in delta.keys() - {'columns', 'migrations'}:
            self.before['schemaObjects'].setdefault(name, [])
        schema = [self.before['schemaColumns'], self.before['schemaObjects']]
        with patch.object(proof, 'ANDREY_INSTALLED_SCHEMA_SHA256', hashlib.sha256(proof.canonical(schema).encode()).hexdigest()):
            self.refresh_proof_pair()
            self.assertEqual(self.compare('unchanged')['migrationBaselineCount'], 267)
            self.after['schemaColumns'].extend(delta['columns']['added'])
            self.after['migrationRows'].extend(delta['migrations']['added'])
            self.after['migrationRows'].sort(key=lambda row: row['MigrationId'])
            self.after['controls']['migrations'] = sorted(self.plan['expectedBaselineMigrations']+ids)
            for key in ('unifiedNewTableCounts', 'unifiedNewColumnCounts'):
                self.after[key] = dict.fromkeys(self.before[key], 0)
            for name in self.after['schemaObjects']:
                for index, row in enumerate(delta[name]['added'], start=1):
                    item = dict(row)
                    if 'owner' in item:
                        item['owner'] = 'test_role'
                    if name == 'triggers' and item['name'].startswith('__internal_fk_trigger_'):
                        trigger = 'RI_ConstraintTrigger_' + item['name'][-3] + '_' + str(index)
                        item['definition'] = item['definition'].replace(item['name'], trigger)
                        item['name'] = trigger
                    self.after['schemaObjects'][name].append(item)
            seeds = self.plan['expectedReleaseSeeds']
            for release_id, seed in enumerate(seeds, start=2):
                start = len(self.after['releaseItems'])
                self.add_seed(seed)
                self.after['releaseRows'][-1]['Id'] = release_id
                for index, item in enumerate(self.after['releaseItems'][start:], start=start+1):
                    item.update(Id=index, AppReleaseId=release_id)
            self.plan['expectedReleaseSeeds'] = seeds
            self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], 4)
            original = copy.deepcopy(self.after)
            for mutate, error in [
                (lambda p: p['unifiedFingerprints'][-1].update(hash='0'*32), 'Existing client balances'),
                (lambda p: p['unifiedNewTableCounts'].update(CaseJournalEntries=1), 'Unexpected data'),
                (lambda p: p['unifiedNewColumnCounts'].update({'InternalChatMessages.CaseIdAtPublication': 1}), 'Unexpected data'),
                (lambda p: p['unifiedNewColumnCounts'].update({'StorageCapacityReservations.SignatureSnapshotAttemptHash': 1}), 'Unexpected data'),
                (lambda p: p['schemaObjects']['indexes'].pop(), 'Unexpected migration schema'),
                (lambda p: p['migrationRows'][-1].update(ProductVersion='0.0.0'), 'Unexpected migration schema'),
                (lambda p: p['releaseRows'][-1].update(Title='changed'), 'Unexpected new release'),
            ]:
                self.after = copy.deepcopy(original)
                mutate(self.after)
                with self.assertRaisesRegex(AssertionError, error):
                    self.compare('startup')

    def test_release_973_preserves_the_installed_972_scope_and_allows_only_its_seed(self):
        self.check_reviewed_release_seed('1.14.972', '2026-12-08-client-payment-links-yandex', '1.14.973', 2)

    def check_reviewed_release_seed(self, installed_version, release_id, version, item_count):
        self.plan = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{installed_version}-installed.json'))
        self.assertEqual(proof.validate_candidate_plan(self.plan), [])
        seed, = self.plan['expectedReleaseSeeds']
        self.assertEqual((seed['releaseId'], seed['version'], len(seed['items'])),
                         (release_id, version, item_count))
        unchanged = self.compare('unchanged')
        self.assertEqual(unchanged['protectedTables'], 16)
        self.assertEqual(unchanged['migrationBaselineCount'], 267)
        self.assertTrue(unchanged['releaseCatalogUnchanged'])
        with self.assertRaisesRegex(AssertionError, 'Unexpected release insertion/removal'):
            self.compare('startup')
        self.add_seed(seed)
        self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], 1)
        self.after['fingerprints'][0]['hash'] = 'f' * 32
        with self.assertRaisesRegex(AssertionError, 'Protected rows'):
            self.compare('startup')



class SecurityCenterAdmissionTests(unittest.TestCase):
    compare = DatabaseProofTests.compare
    refresh_proof_pair = DatabaseProofTests.refresh_proof_pair
    add_seed = DatabaseProofTests.add_seed

    def setUp(self):
        DatabaseProofTests.setUp(self)
        DatabaseProofTests.configure_installed_catalog(self, annual=True)
        self.plan = proof.read_json(Path(__file__).with_name('deployment-baseline-security-center.json'))
        self.installed = proof.read_json(Path(__file__).with_name('deployment-baseline-1.14.978-installed.json'))
        self.assertEqual(dict(self.plan, expectedMigration=None), self.installed)
        self.assertEqual(self.plan['previousRevision'], proof.SECURITY_CENTER_REVISION)
        self.assertEqual(self.plan['expectedMigration'], proof.SECURITY_CENTER_MIGRATION)
        self.assertEqual([seed['version'] for seed in self.plan['expectedReleaseSeeds']], ['1.14.979'])
        self.assertEqual(len(self.plan['expectedBaselineMigrations']), 273)
        self.assertEqual(self.sha(self.plan), proof.SECURITY_CENTER_BASELINE_SHA256)
        self.assertEqual(self.sha(self.installed), proof.SECURITY_CENTER_INSTALLED_BASELINE_SHA256)

    @staticmethod
    def sha(value):
        return hashlib.sha256(proof.canonical(value).encode()).hexdigest()

    def test_unqualified_review_and_upgrade_without_exact_revision_are_denied(self):
        with patch.object(proof, 'SECURITY_CENTER_REVIEW_SHA256', 'not-approved'):
            with self.assertRaisesRegex(AssertionError, 'qualification not approved'):
                proof.validate_candidate_plan(self.plan)
        for invalid in [self.installed, dict(self.plan, previousRevision=proof.CRM_INSTALLED_REVISION),
                        dict(self.plan, expectedMigration=proof.SECURITY_CENTER_MIGRATION + '+extra'),
                        dict(self.plan, expectedMigration=proof.CASE_WORKFLOW_MIGRATIONS),
                        dict(self.plan, expectedBaselineMigrations=self.plan['expectedBaselineMigrations'][:-1]),
                        dict(self.plan, expectedReleaseSeeds=[]), dict(self.plan, expectedPreviousApiSha256='0'*64)]:
            with self.assertRaisesRegex(AssertionError, 'Security center requires|security center installed baseline differs'):
                proof.validate_candidate_plan(invalid)

    def qualified_fixture(self):
        self.review = proof.reviewed_unified(proof.SECURITY_CENTER_MIGRATION)
        self.delta = proof.reviewed_unified_delta(self.review)
        self.assertEqual(proof.validate_candidate_plan(self.plan), [proof.SECURITY_CENTER_MIGRATION])
        self.before.update(migrationRows=self.plan['expectedBaselineMigrationRows'], serverVersionNum=180006)
        self.before['controls']['migrations'] = self.plan['expectedBaselineMigrations']
        for name in self.delta.keys() - {'columns', 'migrations'}:
            self.before['schemaObjects'].setdefault(name, [])
        self.before['schemaObjects']['relations'] = [dict(name=name, kind='r', owner='test_role')
            for name in ('__EFMigrationsHistory', 'Users', 'ObjectAuditEvents')]
        case = proof.reviewed_unified_delta(proof.reviewed_unified(proof.CASE_WORKFLOW_MIGRATIONS))
        tables = sorted(set(proof.installed_unified_tables(case)) | {'ObjectAuditEvents', 'Users'})
        self.assertEqual(proof.unified_existing_tables(self.delta), tables)
        self.assertEqual(proof.unified_added_columns(self.delta), [('ObjectAuditEvents', 'SessionId')])
        self.before['unifiedProjectionColumns'] = {}
        for table in tables:
            columns = [column['name'] for column in self.before['schemaColumns'] if column['table'] == table]
            if not columns:
                columns = ['Id']
                if table == 'ObjectAuditEvents':
                    columns += ['Description', 'MetadataJson']
                if table == 'Users':
                    columns += ['AuthTokenVersion']
                self.before['schemaColumns'].extend(dict(table=table, name=name) for name in columns)
            self.before['unifiedProjectionColumns'][table] = columns
        self.before['unifiedFingerprints'] = [dict(table=table, count=1, hash='f'*32) for table in tables]
        self.before['unifiedNewColumnCounts'] = {'ObjectAuditEvents.SessionId': None}
        self.before['unifiedNewTableCounts'] = dict.fromkeys(proof.SECURITY_CENTER_TABLES)
        schema = [self.before['schemaColumns'], self.before['schemaObjects']]
        self.enterContext(patch.object(proof, 'CASE_INSTALLED_SCHEMA_SHA256', self.sha(schema)))
        self.refresh_proof_pair()

    def apply_fixture(self):
        self.after['schemaColumns'].extend(copy.deepcopy(self.delta['columns']['added']))
        self.after['migrationRows'].extend(copy.deepcopy(self.delta['migrations']['added']))
        self.after['controls']['migrations'].extend(row['MigrationId'] for row in self.delta['migrations']['added'])
        for key in ('unifiedNewTableCounts', 'unifiedNewColumnCounts'):
            self.after[key] = dict.fromkeys(self.before[key], 0)
        for name in self.after['schemaObjects']:
            for index, row in enumerate(self.delta[name]['added'], start=1):
                item = dict(row)
                if 'owner' in item:
                    item['owner'] = 'test_role'
                if name == 'triggers':
                    trigger = 'RI_ConstraintTrigger_' + item['name'][-3] + '_' + str(index)
                    item['definition'] = item['definition'].replace(item['name'], trigger)
                    item['name'] = trigger
                self.after['schemaObjects'][name].append(item)
        seeds = self.plan['expectedReleaseSeeds']
        for seed in seeds:
            self.add_seed(seed)
        self.plan['expectedReleaseSeeds'] = seeds

    def corrections_fixture(self):
        self.qualified_fixture()
        self.apply_fixture()
        self.before = copy.deepcopy(self.after)
        self.before.update(baselineSha256=None, serverVersionNum=180007, utc='2026-10-26T00:00:00Z')
        self.plan = proof.read_json(Path(__file__).with_name('deployment-baseline-corrections.json'))
        ids = proof.CORRECTION_MIGRATIONS.split('+')
        self.assertEqual(proof.validate_candidate_plan(self.plan), ids)
        self.delta = proof.reviewed_unified_delta(proof.reviewed_unified(proof.CORRECTION_MIGRATIONS))
        self.assertEqual(self.before['migrationRows'], self.plan['expectedBaselineMigrationRows'])
        self.before['schemaColumns'].extend(dict(table='ActLineItem', name=k)
                                            for k in ('Id', 'InvoiceLineItemId', 'SourceKey'))
        schema = [self.before['schemaColumns'], self.before['schemaObjects']]
        self.enterContext(patch.object(proof, 'SECURITY_INSTALLED_SCHEMA_SHA256', self.sha(schema)))
        tables = proof.correction_existing_tables()
        self.assertIn('ActLineItem', tables)
        self.before['unifiedProjectionColumns'] = {t: [c['name'] for c in schema[0] if c['table'] == t] for t in tables}
        self.before['unifiedFingerprints'] = [dict(table=t, count=3, hash='c'*32) for t in tables]
        self.before['unifiedNewColumnCounts'] = {}
        self.before['unifiedNewTableCounts'] = dict.fromkeys(proof.CORRECTION_TABLES)
        self.refresh_proof_pair()

    def test_corrections_preserve_act_rows_and_require_the_exact_upgrade(self):
        self.corrections_fixture()
        self.assertEqual(self.compare('unchanged')['migrationBaselineCount'], 274)
        self.after['utc'] = '2026-10-26T00:01:00Z'
        self.apply_fixture()
        self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], 4)
        for table in proof.CORRECTION_TABLES:
            with patch.dict(self.after['unifiedNewTableCounts'], {table: 1}):
                with self.assertRaisesRegex(AssertionError, 'Unexpected data'):
                    self.compare('startup')
        row = next(r for r in self.after['unifiedFingerprints'] if r['table'] == 'ActLineItem')
        with patch.dict(row, hash='d'*32):
            with self.assertRaisesRegex(AssertionError, 'outbox changed'):
                self.compare('startup')
        with patch.dict(self.plan, previousRevision=proof.SECURITY_INSTALLED_REVISION):
            with self.assertRaisesRegex(AssertionError, 'Unexpected corrections source'):
                self.compare('startup')
        self.after['schemaObjects']['indexes'].pop()
        with self.assertRaisesRegex(AssertionError, 'Unexpected migration schema'):
            self.compare('startup')

    def test_installed_task_links_preserve_all_five_workflow_releases_and_admit_only_1008(self):
        self.check_installed_task_release(1007, proof.TASK_LINKS_INSTALLED_REVISION)

    def test_installed_contract_review_preserves_all_prior_items_and_admits_only_1009(self):
        self.check_installed_task_release(1008, proof.CONTRACT_REVIEW_INSTALLED_REVISION)

    def test_installed_termination_client_preserves_all_prior_items_and_admits_only_1010(self):
        self.check_installed_task_release(1009, proof.TERMINATION_CLIENT_INSTALLED_REVISION)

    def test_installed_max_task_alerts_preserves_all_prior_items_and_admits_only_1011(self):
        self.check_installed_task_release(1010, proof.MAX_TASK_ALERTS_INSTALLED_REVISION)

    def test_installed_calendar_scope_preserves_all_prior_items_and_admits_only_1012(self):
        self.check_installed_task_release(1011, proof.CALENDAR_SCOPE_INSTALLED_REVISION)

    def test_installed_calendar_totals_preserves_all_prior_items_and_admits_only_1013(self):
        self.check_installed_task_release(1012, proof.CALENDAR_TOTALS_INSTALLED_REVISION)

    def test_invoice_receipts_reject_a_partial_or_reordered_release_catalog(self):
        path = Path(proof.__file__).with_name('deployment-baseline-invoice-receipts.json')
        plan = proof.read_json(path)
        self.assertEqual(proof.validate_candidate_plan(plan), [proof.INVOICE_RECEIPTS_MIGRATION])
        before = dict(releaseSeen=[], releaseRows=[], releaseItems=[])
        proof.compare_releases(before, before, plan, 'unchanged')
        for changed in (plan['expectedReleaseSeeds'][1:], list(reversed(plan['expectedReleaseSeeds']))):
            with self.assertRaises(AssertionError):
                proof.compare_releases(before, before, dict(plan, expectedReleaseSeeds=changed), 'unchanged')

    def test_installed_case_finance_preserves_all_prior_items_and_admits_only_1014(self):
        self.check_installed_task_release(1013, proof.CASE_FINANCE_INSTALLED_REVISION)

    def test_installed_1014_accepts_only_empty_receipts_and_the_complete_seed_catalog(self):
        self.installed_task_fixture(1014)
        self.before = copy.deepcopy(self.after)
        self.before.update(baselineSha256=None, serverVersionNum=180006, utc='2026-10-26T00:00:00Z')
        schema = [self.before['schemaColumns'], self.before['schemaObjects']]
        self.enterContext(patch.object(proof, 'CORRECTIONS_INSTALLED_SCHEMA_SHA256', self.sha(schema)))
        tables = proof.installed_unified_tables(self.delta)
        self.before['unifiedProjectionColumns'] = {
            table: [c['name'] for c in schema[0] if c['table'] == table] for table in tables}
        self.before['unifiedFingerprints'] = [dict(table=table, count=3, hash='c'*32) for table in tables]
        self.before['unifiedNewColumnCounts'] = {}
        self.before['unifiedNewTableCounts'] = {'InvoiceCreateReceipts': None}
        self.plan = proof.read_json(Path(__file__).with_name('deployment-baseline-invoice-receipts.json'))
        self.delta = proof.reviewed_unified_delta(proof.reviewed_unified(proof.INVOICE_RECEIPTS_MIGRATION))
        self.refresh_proof_pair()
        self.assertEqual(self.compare('unchanged')['migrationBaselineCount'], 277)
        self.apply_fixture()
        # AppReleaseSeedService normalizes any unsupported type to "improved" before persistence.
        for item in self.after['releaseItems'][len(self.before['releaseItems']):]:
            if item['Type'] not in ('new', 'improved', 'fixed', 'important'):
                item['Type'] = 'improved'
        self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], 94)
        with patch.dict(self.after['unifiedNewTableCounts'], InvoiceCreateReceipts=1):
            with self.assertRaisesRegex(AssertionError, 'Unexpected data'):
                self.compare('startup')
        with patch.dict(self.after['releaseItems'][-1], Text='Unexpected content'):
            with self.assertRaisesRegex(AssertionError, 'New release item'):
                self.compare('startup')

    def installed_task_fixture(self, version):
        self.corrections_fixture()
        self.apply_fixture()
        for installed in ('1.14.1000', '1.14.1001', '1.14.1002'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{installed}-installed.json'))
            for seed in previous['expectedReleaseSeeds']:
                self.add_seed(seed, update_plan=False)
        self.assertEqual(proof.TASK_LINKS_REQUIRED_RELEASES,
                         {s['releaseId']: s['version'] for s in previous['expectedReleaseSeeds']})
        for installed in range(1007, version):
            journal = proof.read_json(Path(__file__).with_name(f'deployment-baseline-1.14.{installed}-installed.json'))
            for seed in journal['expectedReleaseSeeds']:
                self.add_seed(seed, update_plan=False)

    def check_installed_task_release(self, version, revision):
        self.installed_task_fixture(version)
        last_version = version
        self.check_installed_security_release(f'1.14.{version}', revision, f'1.14.{version + 1}')
        prior = {row.get('Version'): row['Id'] for row in self.before['releaseRows']}
        for version in range(1001, last_version + 1):
            release = prior[f'1.14.{version}']
            item = next(row for row in self.after['releaseItems'] if row['AppReleaseId'] == release)
            with self.subTest(version=version), patch.dict(item, Text='Changed prior item'):
                with self.assertRaisesRegex(AssertionError, 'Previously published/manual release items changed'):
                    self.compare('startup')
        for version in range(1003, last_version + 1):
            release = prior[f'1.14.{version}']
            with self.subTest(missing_before=version):
                source = dict(self.before,
                              releaseRows=[r for r in self.before['releaseRows'] if r['Id'] != release],
                              releaseItems=[i for i in self.before['releaseItems'] if i['AppReleaseId'] != release])
                with self.assertRaisesRegex(AssertionError, f'Missing or invalid installed release 1.14.{version}'):
                    proof.validate_installed_andrey_source(source, self.plan['previousRevision'])
            with self.subTest(missing_after=version), patch.dict(self.after,
                    releaseRows=[r for r in self.after['releaseRows'] if r['Id'] != release],
                    releaseItems=[i for i in self.after['releaseItems'] if i['AppReleaseId'] != release]):
                with self.assertRaisesRegex(AssertionError, 'Unexpected release insertion/removal'):
                    self.compare('startup')

    def test_installed_workflows_preserve_financial_history_and_admit_exactly_1003_to_1007(self):
        self.corrections_fixture()
        self.apply_fixture()
        for installed in ('1.14.1000', '1.14.1001'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{installed}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.1002', proof.WORKFLOWS_INSTALLED_REVISION,
                                              ['1.14.1007', '1.14.1006', '1.14.1005', '1.14.1004', '1.14.1003'])

    def test_installed_corrections_preserve_nonempty_tables_and_admit_only_1001(self):
        self.corrections_fixture()
        self.apply_fixture()
        previous_tables = set(self.after['unifiedProjectionColumns'])
        self.assertIn('ActLineItem', previous_tables)
        self.assertEqual(set(proof.installed_unified_tables(self.delta)), previous_tables | set(proof.CORRECTION_TABLES))
        self.check_installed_security_release('1.14.1000', proof.CORRECTIONS_INSTALLED_REVISION, '1.14.1001')
        with self.assertRaisesRegex(AssertionError, 'Unexpected corrections source'):
            proof.validate_candidate_plan(dict(self.plan, expectedMigration=proof.CORRECTION_MIGRATIONS))
        with patch.dict(self.before['schemaObjects']['relations'][-1], owner='different_role'):
            with self.assertRaisesRegex(AssertionError, 'schema or ownership'):
                proof.validate_installed_andrey_source(self.before, self.plan['previousRevision'])
        for table in (*proof.CORRECTION_TABLES, 'ActLineItem'):
            with self.subTest(incomplete_projection=table):
                columns = self.before['unifiedProjectionColumns'][table]
                with patch.dict(self.before['unifiedProjectionColumns'], {table: columns[:-1]}):
                    self.refresh_proof_pair()
                    with self.assertRaisesRegex(AssertionError, 'Complete unified row projection'):
                        self.compare('unchanged')

    def test_installed_security_center_preserves_all_rows_and_admits_only_the_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        self.check_installed_security_release('1.14.979', proof.SECURITY_INSTALLED_REVISION, '1.14.980')

    def test_installed_980_preserves_security_and_invoice_rows_and_admits_only_the_postal_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        invoice = proof.read_json(Path(__file__).with_name('deployment-baseline-1.14.979-installed.json'))
        self.add_seed(invoice['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.980', proof.INVOICE_INSTALLED_REVISION, '1.14.981')

    def test_installed_981_preserves_security_and_postal_rows_and_admits_only_the_next_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.981', proof.POSTAL_INSTALLED_REVISION, '1.14.982')

    def test_installed_speed_release_preserves_all_rows_and_allows_only_the_invoice_view_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.982-881005871', proof.TEST_SPEED_INSTALLED_REVISION, '1.14.983')

    def test_vite_installation_admits_only_the_hearing_release(self):
        self.check_installed_983('1.14.983-9b91fa9ee', proof.VITE_INSTALLED_REVISION, '1.14.984')

    def test_hearing_installation_admits_only_the_followup_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.984', proof.HEARING_INSTALLED_REVISION, '1.14.985')

    def test_court_installation_admits_only_the_deadline_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.985', proof.COURT_INSTALLED_REVISION, '1.14.986')

    def test_deadline_installation_admits_only_the_approval_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.986', proof.DEADLINE_INSTALLED_REVISION, '1.14.987')

    def test_result_approval_installation_admits_only_the_recovery_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.987', proof.RESULT_APPROVAL_INSTALLED_REVISION, '1.14.988')

    def test_recovery_installation_admits_only_the_configuration_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.988', proof.RECOVERY_INSTALLED_REVISION, '1.14.989')

    def test_configuration_installation_admits_only_the_court_calendar_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.989', proof.CONFIGURATION_INSTALLED_REVISION, '1.14.990')

    def test_court_calendar_installation_admits_only_the_calendar_filters_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988', '1.14.989'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.990', proof.COURT_CALENDAR_INSTALLED_REVISION, '1.14.991')

    def test_calendar_filter_installation_admits_only_the_calendar_chat_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988', '1.14.989', '1.14.990'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.991', proof.CALENDAR_FILTER_INSTALLED_REVISION, '1.14.992')

    def test_calendar_chat_installation_admits_only_the_contracts_court_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988', '1.14.989', '1.14.990', '1.14.991'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.992', proof.CALENDAR_CHAT_INSTALLED_REVISION, '1.14.993')

    def test_contracts_court_installation_admits_only_the_court_automation_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988', '1.14.989', '1.14.990', '1.14.991', '1.14.992'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.993', proof.CONTRACTS_COURT_INSTALLED_REVISION, '1.14.994')

    def test_court_automation_installation_admits_only_the_schedule_invoice_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988', '1.14.989', '1.14.990', '1.14.991', '1.14.992', '1.14.993'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.994', proof.COURT_AUTOMATION_INSTALLED_REVISION, '1.14.995')

    def test_schedule_invoice_installation_admits_only_the_court_assignment_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988', '1.14.989', '1.14.990', '1.14.991', '1.14.992', '1.14.993', '1.14.994'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.995', proof.SCHEDULE_INVOICE_INSTALLED_REVISION, '1.14.996')

    def test_court_assignment_installation_admits_only_the_installment_update_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871', '1.14.983-9b91fa9ee', '1.14.984', '1.14.985', '1.14.986', '1.14.987', '1.14.988', '1.14.989', '1.14.990', '1.14.991', '1.14.992', '1.14.993', '1.14.994', '1.14.995'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.996', proof.COURT_ASSIGNMENT_INSTALLED_REVISION, '1.14.997')

    def test_installed_983_preserves_all_rows_without_replaying_the_invoice_view_release(self):
        self.check_installed_983('1.14.983', proof.INVOICE_VIEW_INSTALLED_REVISION)

    def test_backend_speed_preserves_installed_983_without_seeds(self):
        self.check_installed_983('1.14.983-fe10d3ced', proof.BACKEND_SPEED_INSTALLED_REVISION)

    def test_deploy_speed_preserves_installed_983_without_seeds(self):
        self.check_installed_983('1.14.983-046ee33af', proof.DEPLOY_SPEED_INSTALLED_REVISION)

    def check_installed_983(self, version, revision, next_version=None):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981', '1.14.982-881005871'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release(version, revision, next_version)

    def test_installed_982_preserves_all_rows_and_rejects_replaying_the_postal_pause_release(self):
        self.qualified_fixture()
        self.apply_fixture()
        for source in ('1.14.979', '1.14.980', '1.14.981'):
            previous = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{source}-installed.json'))
            self.add_seed(previous['expectedReleaseSeeds'][0])
        self.check_installed_security_release('1.14.982', proof.POSTAL_PAUSE_INSTALLED_REVISION, None)

    def check_installed_security_release(self, installed_version, revision, version):
        self.before = copy.deepcopy(self.after)
        self.before['baselineSha256'] = None
        self.before['serverVersionNum'] = 180007
        self.plan = proof.read_json(Path(__file__).with_name(f'deployment-baseline-{installed_version}-installed.json'))
        self.assertEqual(proof.validate_candidate_plan(self.plan), [])
        self.assertEqual(self.plan['expectedBaselineMigrationRows'], self.before['migrationRows'])
        self.assertEqual(self.plan['previousRevision'], revision)
        self.assertEqual(self.plan['expectedMigration'], None)
        expected_versions = version if isinstance(version, list) else ([] if version is None else [version])
        self.assertEqual([seed['version'] for seed in self.plan['expectedReleaseSeeds']], expected_versions)
        invalid_seeds = [] if version is not None else proof.read_json(
            Path(__file__).with_name('deployment-baseline-1.14.981-installed.json'))['expectedReleaseSeeds']
        for invalid in [dict(self.plan, expectedMigration=proof.SECURITY_CENTER_MIGRATION),
                        dict(self.plan, expectedBaselineMigrationRows=self.before['migrationRows'][:-1]),
                        dict(self.plan, expectedReleaseSeeds=invalid_seeds)]:
            with self.assertRaises(AssertionError):
                proof.validate_candidate_plan(invalid)
        corrections = revision in proof.CORRECTIONS_PROFILE
        schema = [self.before['schemaColumns'], self.before['schemaObjects']]
        pin = 'CORRECTIONS_INSTALLED_SCHEMA_SHA256' if corrections else 'SECURITY_INSTALLED_SCHEMA_SHA256'
        self.enterContext(patch.object(proof, pin, self.sha(schema)))
        tables = proof.installed_unified_tables(self.delta)
        protected = (*proof.SECURITY_CENTER_TABLES, 'Users', 'ObjectAuditEvents')
        if corrections:
            protected += (*proof.CORRECTION_TABLES, 'ActLineItem')
        self.assertTrue(set(protected) <= set(tables))
        self.before['unifiedProjectionColumns'] = {table: [c['name'] for c in schema[0] if c['table'] == table] for table in tables}
        self.assertIn('SessionId', self.before['unifiedProjectionColumns']['ObjectAuditEvents'])
        self.before['unifiedFingerprints'] = [dict(table=table, count=3, hash='c'*32) for table in tables]
        self.before['unifiedNewColumnCounts'] = {}
        self.before['unifiedNewTableCounts'] = {}
        self.refresh_proof_pair()
        self.assertEqual(self.compare('unchanged')['migrationBaselineCount'], 277 if corrections else 274)
        self.after['utc'] = '2026-10-26T00:02:00+00:00'
        if version is None:
            result = self.compare('startup')
            self.assertEqual(result['reviewedReleaseSeeds'], 0)
            self.assertTrue(result['releaseCatalogUnchanged'])
            for row, key in [(self.after['releaseRows'][-1], 'Title'), (self.after['releaseItems'][-1], 'Text')]:
                with patch.dict(row, {key: 'Changed prior release'}):
                    with self.assertRaisesRegex(AssertionError, 'Release catalog changed'):
                        self.compare('startup')
        else:
            previous_row = self.after['releaseRows'][-1]
            for seed in self.plan['expectedReleaseSeeds']:
                self.add_seed(seed, update_plan=False)
                self.after['releaseRows'][-1].update(CreatedAt='2026-10-26T00:01:30Z', UpdatedAt='2026-10-26T00:01:30Z')
            self.assertEqual(self.compare('startup')['reviewedReleaseSeeds'], len(expected_versions))
            with patch.dict(previous_row, Title='Changed prior release'):
                with self.assertRaisesRegex(AssertionError, 'Previously published/manual release row changed'):
                    self.compare('startup')
        with patch.dict(self.after['fingerprints'][0], hash='invalid'):
            with self.assertRaisesRegex(AssertionError, 'Invalid security center protected row evidence'):
                self.compare('startup')
        for table in protected:
            row = next(item for item in self.after['unifiedFingerprints'] if item['table'] == table)
            with self.subTest(changed_table=table), patch.dict(row, hash='d'*32):
                with self.assertRaisesRegex(AssertionError, 'outbox changed'):
                    self.compare('startup')
        with patch.dict(self.after['migrationRows'][-1], ProductVersion='incorrect'):
            with self.assertRaisesRegex(AssertionError, 'ProductVersion'):
                self.compare('startup')

    def test_security_center_upgrade_requires_exact_baseline_schema_delta_and_owners(self):
        self.qualified_fixture()
        self.assertEqual(self.compare('unchanged')['migrationBaselineCount'], 273)
        self.apply_fixture()
        result = self.compare('startup')
        self.assertEqual(result['reviewedReleaseSeeds'], 1)
        self.assertEqual(len(self.after['migrationRows']), 274)
        with self.assertRaises(AssertionError):
            self.compare('unchanged')
        original = self.after
        for mutate, error in [
            (lambda p: p['schemaObjects']['types'][0].update(owner='other'), 'Unexpected migration object owner'),
            (lambda p: p['schemaObjects']['relations'][-1].update(owner='other'), 'Unexpected migration object owner'),
            (lambda p: p['schemaObjects']['indexes'].pop(), 'Unexpected migration schema'),
            (lambda p: p['schemaObjects']['triggers'][0].update(enabled='D'), 'Unexpected migration schema'),
            (lambda p: p['schemaObjects']['sequences'][0].update(increment=2), 'Unexpected migration schema'),
            (lambda p: p['schemaColumns'].append(dict(table='Users', name='Extra')), 'Unexpected migration schema'),
            (lambda p: p['migrationRows'][-1].update(ProductVersion='0.0.0'), 'Unexpected migration schema'),
            (lambda p: p['controls']['migrations'].append('extra'), 'Unexpected migration IDs'),
            (lambda p: p['releaseItems'][-1].update(Text='altered'), 'release item content'),
        ]:
            with self.subTest(error=error):
                self.after = copy.deepcopy(original)
                mutate(self.after)
                with self.assertRaisesRegex(AssertionError, error):
                    self.compare('startup')
        self.before['schemaObjects']['relations'][0]['owner'] = 'both-snapshots-edited'
        self.refresh_proof_pair()
        with self.assertRaisesRegex(AssertionError, 'schema or ownership differs'):
            self.compare('unchanged')

    def test_security_center_requires_all_existing_rows_and_empty_new_structures(self):
        self.qualified_fixture()
        self.apply_fixture()
        for key in ('unifiedNewColumnCounts', 'unifiedNewTableCounts'):
            for table in self.after[key]:
                with self.subTest(table=table):
                    self.after[key][table] = 1
                    with self.assertRaisesRegex(AssertionError, 'Unexpected data'):
                        self.compare('startup')
                    self.after[key][table] = 0
        for table in ('ObjectAuditEvents', 'Users', 'CaseJournalEntries', 'ClientBalanceTransactions'):
            with self.subTest(table=table):
                row = next(row for row in self.after['unifiedFingerprints'] if row['table'] == table)
                row['hash'] = 'a'*32
                with self.assertRaisesRegex(AssertionError, 'outbox changed'):
                    self.compare('startup')
                row['hash'] = 'f'*32
        self.before['unifiedProjectionColumns']['ObjectAuditEvents'].remove('MetadataJson')
        self.refresh_proof_pair()
        with self.assertRaisesRegex(AssertionError, 'Complete unified row projection required'):
            self.compare('unchanged')

    def test_security_center_rejects_changed_review_delta_and_unexpected_qualification_scope(self):
        self.qualified_fixture()
        read_json = proof.read_json
        changed = {'deploy-security-center-review.json': dict(self.review, postgresVersion='180007')}

        def read(path):
            name = Path(path).name
            return changed[name] if name in changed else read_json(path)

        self.enterContext(patch.object(proof, 'read_json', read))
        with self.assertRaisesRegex(AssertionError, 'admission changed'):
            proof.validate_candidate_plan(self.plan)
        changed = {'deploy-security-center-delta.json': copy.deepcopy(self.delta)}
        changed['deploy-security-center-delta.json']['columns']['added'][0]['type'] = 'tampered'
        with self.assertRaisesRegex(AssertionError, 'schema fixture changed'):
            proof.validate_candidate_plan(self.plan)
        for mutate in [
            lambda d: d['constraints']['removed'].append(dict(table='Users')),
            lambda d: d['columns']['added'].append(dict(table='Users', name='unexpected')),
            lambda d: next(row for row in d['columns']['added'] if row['table']=='ObjectAuditEvents').update(nullable=False),
            lambda d: d['relations']['added'].append(dict(kind='r', name='unexpected')),
            lambda d: d['routines']['added'].append(dict(name='unexpected')),
            lambda d: d['triggers']['added'][0].update(internal=False),
            lambda d: d['migrations']['added'][0].update(ProductVersion='0.0.0'),
        ]:
            delta = copy.deepcopy(self.delta)
            mutate(delta)
            with self.assertRaises(AssertionError):
                proof.validate_security_delta(delta)


if __name__ == '__main__':
    unittest.main()
