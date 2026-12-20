import base64
import copy
from decimal import Decimal
import hashlib
import importlib.util
import io
import os
import subprocess
import sys
from pathlib import Path
import tarfile
import tempfile
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('history_proof', Path(__file__).with_name('deploy-history-archive.py'))
proof = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proof)


class HistoryArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='pp-history-proof-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.contents = {proof.KNOWN_HARDLINK: b'historical independent copy', 'same.backup': b'same', 'old.backup': b'old'}
        self.base = self.manifest(self.contents)
        self.current_contents = {k: v for k, v in self.contents.items() if k != 'old.backup'} | {'new.backup': b'new'}
        self.current = self.manifest(self.current_contents)
        self.current['.']['mtimeNs'] += 1
        self.base_raw, self.current_raw = self.raw(self.base), self.raw(self.current)
        self.plan = proof.plan_history(self.base_raw, self.current_raw)
        self.base_path, self.delta_path = self.root/'base.tar', self.root/'delta.tar'
        self.archive(self.base_path, self.base, self.contents)
        self.delta = {k: self.current[k] for k in self.plan['deltaPaths']}
        self.archive(self.delta_path, self.delta, self.current_contents)

    def manifest(self, contents):
        result = {}
        for name, data in contents.items():
            result[name] = dict(path=name, kind='file', mode=0o600, uid=123, gid=456,
                                mtimeNs=1700000000123456789, xattrs={}, size=len(data),
                                nlink=3 if name == proof.KNOWN_HARDLINK else 1,
                                sha256=hashlib.sha256(data).hexdigest())
            parent = name.rpartition('/')[0]
            while parent:
                result.setdefault(parent, dict(path=parent, kind='directory', mode=0o700, uid=123, gid=456,
                                               mtimeNs=1700000000123456789, xattrs={}))
                parent = parent.rpartition('/')[0]
        result['.'] = dict(path='.', kind='directory', mode=0o700, uid=123, gid=456, mtimeNs=1700000000123456789, xattrs={})
        return result

    def raw(self, entries):
        return proof.canonical(dict(schemaVersion=1, root=proof.ROOT, entries=[entries[k] for k in sorted(entries)]))

    def archive(self, path, entries, contents, change=None):
        with tarfile.open(path, 'w', format=tarfile.PAX_FORMAT, encoding='utf-8', errors='surrogateescape') as archive:
            for name, entry in sorted(entries.items()):
                member = tarfile.TarInfo('backups' if name == '.' else 'backups/'+name)
                member.uid, member.gid, member.mode = entry['uid'], entry['gid'], entry['mode']
                member.mtime = entry['mtimeNs']//1000000000
                member.pax_headers = {'mtime': str(Decimal(entry['mtimeNs'])/1000000000)}
                for key, value in entry['xattrs'].items():
                    member.pax_headers['SCHILY.xattr.'+key] = base64.b64decode(value).decode('utf-8', 'surrogateescape')
                if entry['kind'] == 'directory':
                    member.type = tarfile.DIRTYPE
                    data = None
                else:
                    member.size = len(contents[name])
                    data = io.BytesIO(contents[name])
                if change:
                    change(name, member)
                archive.addfile(member, data)

    def verify(self, **overrides):
        args = dict(base_raw=self.base_raw, current_raw=self.current_raw, after_raw=self.current_raw,
                    base_archive=self.base_path, delta_archive=self.delta_path,
                    expected_base_sha=hashlib.sha256(self.base_path.read_bytes()).hexdigest(),
                    expected_delta_sha=hashlib.sha256(self.delta_path.read_bytes()).hexdigest(),
                    reviewed_changes=self.plan['currentManifestSha256'])
        return proof.verify_complete_history(**(args | overrides))

    def test_complete_coverage_retains_removed_point_and_never_claims_ci_or_offsite_acceptance(self):
        result = self.verify()
        self.assertEqual(set(result['coverage']), set(self.current))
        self.assertEqual(result['coverage']['same.backup'], 0)
        self.assertEqual(result['coverage']['new.backup'], 1)
        self.assertEqual(result['coverage']['.'], 1)
        self.assertEqual(result['removedPathsRetainedInBaseArchive'], ['old.backup'])
        self.assertTrue(self.base_path.exists())
        self.assertFalse(result['rootAccepted'] or result['verifiedOutsideVps'] or result['qualifiesCI'] or result['automaticDeletion'])
        self.assertFalse(result['sourceAndArchiveNlinkEquivalent'])
        self.assertEqual(result['sourceHardlinkRecords'], [{'path': proof.KNOWN_HARDLINK, 'nlink': 3}])

    def test_retained_delta_is_exact_and_only_for_fully_expired_sets(self):
        import runpy
        from unittest.mock import patch
        helper = runpy.run_path(str(Path(proof.__file__).with_name('deploy-history-source-proof.py')))
        check = helper['validate_retained_delta']
        def slot(day):
            stem = f'2026/12/{day}/payplanner_postgresql_202612{day}_180001_123_' + 'a'*32 + '_auto_1800.backup'
            return {stem + suffix: b'file' for suffix in helper['SUFFIXES']}
        names = {k: 1 for k in slot(12)}
        current = self.manifest(slot(13))
        old, delta = helper['RETAINED_MANIFEST'], helper['RETAINED_DELTA']
        with self.assertRaises(ValueError):
            check(names, current, old, delta)
        expected = hashlib.sha256(proof.canonical(sorted(names))).hexdigest()
        with patch.dict(check.__globals__, {'RETAINED_PATHS': expected}):
            check(names, current, old, delta)
            for args in [(names, current, old, 'f'*64), (names, current, 'a'*64, delta),
                         ({}, current, old, delta), (dict.fromkeys(names, 0), current, old, delta),
                         (names, self.manifest(slot(12)), old, delta),
                         (names, self.manifest(slot(11)), old, delta)]:
                with self.assertRaises(ValueError):
                    check(*args)

    def test_manual_transfer_strictly_checks_prior_archives_and_scheduled_rotation(self):
        import runpy
        from unittest.mock import patch
        helper = runpy.run_path(str(Path(proof.__file__).with_name('deploy-history-source-proof.py')))
        prefix = helper['MANUAL'] + '/'
        manual = {prefix + name: name.encode() for name in
                  ('SHA256SUMS', 'current-release.tar.gz', 'database.list', 'source-revision.txt')}

        def slot(hour):
            path = f'2026/12/20/payplanner_postgresql_20261220_{hour:02}0000_123_' + 'a'*32 + f'_auto_{hour:02}00.backup'
            return {path + suffix: b'test' for suffix in helper['SUFFIXES']}

        old = manual | slot(0) | slot(6) | {'preserve': b'permanent'}
        prior = old | {'recent': b'recent'}
        current = slot(6) | slot(12) | {'preserve': b'permanent', 'recent': b'recent'}
        base, previous, live = map(self.manifest, (old, prior, current))
        live['.']['mtimeNs'] += 1
        live['2026/12/20']['mtimeNs'] += 1
        original = self.raw(previous)
        manual_rows = [previous[key] for key in sorted(previous) if key.startswith(helper['MANUAL'])]
        sha = lambda data: hashlib.sha256(data).hexdigest()
        self.archive(self.base_path, base, old)
        pins = {'ORIGINAL_MANIFEST': sha(original), 'MANUAL_DIGEST': sha(proof.canonical(manual_rows)),
                'BASE_TAR': sha(self.base_path.read_bytes())}
        with patch.dict(helper['validate_transfer'].__globals__, pins), patch.object(proof.runpy, 'run_path', return_value=helper | pins):
            with self.assertRaises(ValueError):
                proof.parse_manifest(self.raw(live))
            for change in ('missing', 'unexpected', 'metadata', 'content', 'link', 'partial', 'returned',
                           'extra-rotation-loss', 'incomplete', 'replacement', 'gap', 'anchor', 'new-mode', 'new-xattr'):
                candidate = copy.deepcopy(live)
                if change == 'missing':
                    del candidate['recent']
                elif change == 'unexpected':
                    candidate['extra'] = dict(candidate['recent'], path='extra')
                elif change == 'metadata':
                    candidate['preserve']['mode'] += 1
                elif change == 'content':
                    candidate['recent']['sha256'] = 'a'*64
                elif change == 'link':
                    candidate['recent']['nlink'] = 2
                elif change == 'partial':
                    candidate[helper['MANUAL']] = previous[helper['MANUAL']]
                elif change == 'returned':
                    candidate.update({e['path']: e for e in manual_rows})
                elif change == 'new-mode':
                    candidate[next(iter(slot(12)))]['mode'] += 1
                elif change == 'new-xattr':
                    candidate[next(iter(slot(12)))]['xattrs'] = {'user.other': 'YQ=='}
                elif change == 'extra-rotation-loss':
                    for name in slot(6):
                        del candidate[name]
                elif change == 'incomplete':
                    del candidate[next(iter(slot(12)))]
                elif change == 'replacement':
                    candidate = {k.replace('a'*32, 'b'*32): dict(v, path=k.replace('a'*32, 'b'*32)) for k, v in candidate.items()}
                elif change == 'gap':
                    candidate = self.manifest(slot(6) | slot(18) | {'preserve': b'permanent', 'recent': b'recent'})
                with self.subTest(change=change), self.assertRaises(ValueError):
                    proof.parse_manifest(self.raw(candidate), transfer_anchor=original + (b' ' if change == 'anchor' else b''))
            latest = self.raw(live)
            third = self.root/'latest.tar'
            first = proof.plan_history(self.raw(base), original)
            second = proof.plan_history(original, latest, transfer_anchor=original)
            self.archive(self.delta_path, {k: previous[k] for k in first['deltaPaths']}, prior)
            self.archive(third, {k: live[k] for k in second['deltaPaths']}, current)
            args = dict(base_raw=self.raw(base), previous_raw=original, previous_after=original,
                        current_raw=latest, after_raw=latest, base_archive=self.base_path, previous_archive=self.delta_path,
                        delta_archive=third, expected_base_sha=pins['BASE_TAR'], expected_previous_sha=sha(self.delta_path.read_bytes()),
                        expected_delta_sha=sha(third.read_bytes()), reviewed_previous=sha(original),
                        reviewed_changes=sha(latest), transfer_anchor=original)
            result = proof.verify_incremental_history(**args)
            self.assertEqual(result['sourceHardlinkRecords'], [])
            self.assertEqual(result['manualTransfer']['manifestSha256'], sha(latest))
            self.assertFalse(result['rootAccepted'])
            self.assertEqual(set(result['coverage']), set(live))
            for key in ('after_raw', 'expected_previous_sha', 'expected_base_sha', 'expected_delta_sha', 'reviewed_changes'):
                with self.subTest(key=key), self.assertRaises(ValueError):
                    proof.verify_incremental_history(**(args | {key: b'bad'}))
            with self.assertRaises((ValueError, OSError)):
                proof.verify_incremental_history(**(args | {'base_archive': self.root/'missing.tar'}))
            self.archive(self.base_path, base, old | {proof.KNOWN_HARDLINK: b'x'*len(old[proof.KNOWN_HARDLINK])})
            with self.assertRaises(ValueError):
                proof.verify_incremental_history(**(args | {'expected_base_sha': sha(self.base_path.read_bytes())}))

    @unittest.skipUnless(os.name == 'posix', 'Linux source descriptor checks')
    def test_source_requires_explicit_selection_and_rejects_links_and_partial_restore(self):
        import runpy
        from unittest.mock import patch
        helper = runpy.run_path(str(Path(proof.__file__).with_name('deploy-history-source-proof.py')))
        inventory = helper['manifest_bytes']
        folder = self.root/'history'
        folder.mkdir()
        file = folder/'ordinary'
        file.write_bytes(b'test')
        with patch.dict(inventory.__globals__, {'ROOT': str(folder)}):
            with self.assertRaises(ValueError):
                inventory()
            with self.assertRaises(ValueError):
                inventory('unknown')
            self.assertTrue(inventory(helper['PROFILE']))
            for make in (lambda path: path.symlink_to(file), lambda path: os.link(file, path), lambda path: path.mkdir()):
                invalid = folder/helper['MANUAL']
                make(invalid)
                with self.assertRaises(ValueError):
                    inventory(helper['PROFILE'])
                if invalid.is_dir():
                    invalid.rmdir()
                else:
                    invalid.unlink()
            target = folder/proof.KNOWN_HARDLINK
            target.parent.mkdir()
            target.write_bytes(b'legacy')
            os.link(target, self.root/'legacy-link1')
            os.link(target, self.root/'legacy-link2')
            self.assertTrue(inventory())
            with self.assertRaises(ValueError):
                inventory(helper['PROFILE'])

    def incremental(self, **overrides):
        contents = self.current_contents | {'third.backup': b'latest'}
        latest = self.manifest(contents)
        latest['.']['mtimeNs'] += 2
        latest['same.backup']['mode'] = 0o640
        raw = self.raw(latest)
        plan = proof.plan_history(self.current_raw, raw)
        third = self.root/'third.tar'
        self.archive(third, {k: latest[k] for k in plan['deltaPaths']}, contents)
        def digest(path):
            return hashlib.sha256(path.read_bytes()).hexdigest()
        args = dict(base_raw=self.base_raw, previous_raw=self.current_raw, previous_after=self.current_raw,
                    current_raw=raw, after_raw=raw, base_archive=self.base_path, previous_archive=self.delta_path,
                    delta_archive=third, expected_base_sha=digest(self.base_path),
                    expected_previous_sha=digest(self.delta_path), expected_delta_sha=digest(third),
                    reviewed_previous=self.plan['currentManifestSha256'], reviewed_changes=plan['currentManifestSha256'])
        return proof.verify_incremental_history(**(args | overrides))

    def test_incremental_verifies_both_existing_tars_and_refreshes_changed_metadata(self):
        previous = self.verify()
        verified = self.incremental()
        self.assertEqual(verified['archives'][:2], previous['archives'])
        self.assertEqual(verified['previousCoverageSha256'], previous['coverageSha256'])
        self.assertEqual(verified['previousManifestSha256'], previous['currentManifestSha256'])
        self.assertEqual(verified['coverage'][proof.KNOWN_HARDLINK], 0)
        self.assertEqual(verified['coverage']['new.backup'], 1)
        for name in ['.', 'third.backup', 'same.backup']:
            self.assertEqual(verified['coverage'][name], 2)
        self.assertFalse(verified['rootAccepted'] or verified['verifiedOutsideVps'] or verified['qualifiesCI'])

    def test_incremental_rejects_any_archive_or_review_mismatch_or_source_drift(self):
        for key in ['expected_base_sha', 'expected_previous_sha', 'expected_delta_sha',
                    'reviewed_previous', 'reviewed_changes', 'previous_after', 'after_raw']:
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.incremental(**{key: self.base_raw if 'after' in key else 'a'*64})

    def test_only_identical_file_bytes_and_metadata_are_reused(self):
        for key, value in [('mtimeNs', 1700000000123456790), ('mode', 0o640), ('uid', 124), ('gid', 457),
                           ('xattrs', {'user.note': base64.b64encode(b'changed').decode()})]:
            with self.subTest(field=key):
                entries = copy.deepcopy(self.current)
                entries['same.backup'][key] = value
                plan = proof.plan_history(self.base_raw, self.raw(entries))
                self.assertNotIn('same.backup', plan['reusedPaths'])
                self.assertIn('same.backup', plan['deltaPaths'])

    def test_removed_or_changed_source_requires_exact_review(self):
        for review in [None, '', 'a'*64, hashlib.sha256(self.base_raw).hexdigest()]:
            with self.subTest(review=review):
                with self.assertRaisesRegex(ValueError, 'exact manifest review'):
                    self.verify(reviewed_changes=review)

    def test_source_change_during_transfer_fails_before_adoption(self):
        with self.assertRaisesRegex(ValueError, 'changed during transfer'):
            self.verify(after_raw=self.base_raw)

    def test_wrong_retained_or_delta_hash_is_rejected(self):
        for key in ['expected_base_sha', 'expected_delta_sha']:
            with self.subTest(archive=key):
                with self.assertRaisesRegex(ValueError, 'hash differs'):
                    self.verify(**{key: 'f'*64})

    def test_missing_delta_file_is_rejected(self):
        entries = {k: v for k, v in self.delta.items() if k != 'new.backup'}
        self.archive(self.delta_path, entries, self.current_contents)
        with self.assertRaisesRegex(ValueError, 'entry set differs'):
            self.verify()

    def test_changed_retained_file_is_rejected_even_when_callers_provide_its_new_tar_hash(self):
        self.archive(self.base_path, self.base, self.contents | {'same.backup': b'evil'})
        with self.assertRaisesRegex(ValueError, 'file content'):
            self.verify()

    def test_archive_metadata_and_text_only_acl_are_rejected(self):
        mutations = [lambda m: setattr(m, 'mode', 0o777), lambda m: setattr(m, 'uid', 999),
                     lambda m: m.pax_headers.update(mtime='1700000000.000000001'),
                     lambda m: m.pax_headers.update({'SCHILY.acl.access': 'user::rwx'})]
        for mutate in mutations:
            with self.subTest(mutation=mutations.index(mutate)):
                self.archive(self.delta_path, self.delta, self.current_contents,
                             lambda name, member: mutate(member) if name == 'new.backup' else None)
                with self.assertRaises(ValueError):
                    self.verify()

    def test_binary_xattrs_round_trip_and_mismatch_fail_closed(self):
        entries = copy.deepcopy(self.delta)
        entries['new.backup']['xattrs'] = {'user.binary': base64.b64encode(b'\x00\xff\x01').decode()}
        self.archive(self.delta_path, entries, self.current_contents)
        proof.verify_archive(self.delta_path, entries)
        with self.assertRaisesRegex(ValueError, 'xattrs/ACL'):
            proof.verify_archive(self.delta_path, self.delta)

    def test_trailing_nonzero_data_is_rejected(self):
        with self.delta_path.open('ab') as output:
            output.write(b'not a second accepted archive')
        with self.assertRaisesRegex(ValueError, 'trailing TAR'):
            self.verify()

    def test_archive_symlink_and_extra_entry_are_rejected(self):
        self.archive(self.delta_path, self.delta | {'extra.backup': self.base['old.backup']}, self.current_contents | {'extra.backup': b'old'})
        with self.assertRaises(ValueError):
            self.verify()
        link = self.root/'linked.tar'
        os.symlink(self.base_path, link)
        with self.assertRaisesRegex(ValueError, 'ordinary independent'):
            self.verify(base_archive=link)

    def test_hardlinked_local_archive_is_not_an_independent_backup(self):
        os.link(self.base_path, self.root/'another-name.tar')
        with self.assertRaisesRegex(ValueError, 'ordinary independent'):
            self.verify()

    def test_manifest_rejects_unknown_links_path_traversal_missing_parent_and_noncanonical_json(self):
        for mode in ['unknown-link', 'traversal', 'missing-parent', 'noncanonical']:
            with self.subTest(mode=mode):
                entries = copy.deepcopy(self.base)
                if mode == 'unknown-link': entries['same.backup']['nlink'] = 2
                elif mode == 'traversal': entries['../escape'] = entries.pop('same.backup') | {'path': '../escape'}
                elif mode == 'missing-parent': entries.pop(proof.KNOWN_HARDLINK.rpartition('/')[0])
                raw = self.raw(entries) if mode != 'noncanonical' else self.base_raw + b' '
                with self.assertRaises(ValueError): proof.parse_manifest(raw)

    def test_unchanged_current_history_transfers_directories_without_retransferring_files(self):
        plan = proof.plan_history(self.base_raw, self.base_raw)
        self.assertFalse(plan['requiresSourceChangeReview'])
        self.assertEqual(plan['deltaFileBytes'], 0)
        self.assertTrue(all(self.base[k]['kind'] == 'directory' for k in plan['deltaPaths']))

    def cli(self, *arguments):
        return subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('deploy-history-archive.py')), *arguments],
                              capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)

    def test_cli_requires_explicit_mode_and_complete_arguments(self):
        for arguments in [(), ('verify',), ('plan', '--base-manifest', str(self.base_path))]:
            with self.subTest(arguments=arguments):
                self.assertNotEqual(self.cli(*arguments).returncode, 0)

    def test_cli_plan_is_exclusive_and_does_not_overwrite_existing_proof(self):
        base, current, output = self.root/'base.json', self.root/'current.json', self.root/'proof.json'
        base.write_bytes(self.base_raw)
        current.write_bytes(self.current_raw)
        arguments = ('plan', '--base-manifest', str(base), '--current-manifest', str(current), '--output', str(output))
        first = self.cli(*arguments)
        self.assertEqual(first.returncode, 0, first.stderr)
        before = output.read_bytes()
        self.assertNotEqual(self.cli(*arguments).returncode, 0)
        self.assertEqual(output.read_bytes(), before)

    def test_failed_cli_verification_does_not_write_an_adoption_receipt(self):
        base, current, after, output = (self.root/name for name in ['base.json', 'current.json', 'after.json', 'failed.json'])
        base.write_bytes(self.base_raw)
        current.write_bytes(self.current_raw)
        after.write_bytes(self.base_raw)
        result = self.cli('verify', '--base-manifest', str(base), '--current-manifest', str(current),
                          '--after-manifest', str(after), '--base-archive', str(self.base_path),
                          '--delta-archive', str(self.delta_path), '--base-sha256', 'a'*64,
                          '--delta-sha256', 'b'*64, '--output', str(output))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(output.exists())


if __name__ == '__main__':
    unittest.main()
