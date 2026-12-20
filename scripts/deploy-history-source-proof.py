#!/usr/bin/env python3
"""Read-only immutable-history proof. OUTPUT is exclusive; --stdout writes only JSON."""
import base64
import datetime
import re
import hashlib
import json
import os
import stat
import sys

ROOT = '/opt/payplanner/shared/backups'
KNOWN_HARDLINK = 'manual-pre-09ae8b58-20260922-021158/current-release.tar.gz'
NOFOLLOW = os.O_NOFOLLOW | os.O_CLOEXEC if os.name == 'posix' else None
# No automatic fallback. Only the reviewed transfer of this entire directory is allowed.
PROFILE = 'offsite-manual-20260922-v1'
MANUAL = KNOWN_HARDLINK.split('/')[0]
ORIGINAL_MANIFEST = '7b9dddf2b27f55a430e48ab0e895b74947f3863a14179280ee761b84df9beb98'
MANUAL_DIGEST = '4bd1b543ee0efeebb00660656d0e0b22f4a6a80dbb3d5d414c1b72cab6881654'
BASE_TAR = 'af4065316e53683467949f0767612594f84811c46fcc6ba0c6e2b9b403a20205'
SUFFIXES = {'', '.fileset', '.managedfiles', '.manifest.json', '.nativefiles', '.references'}
SCHEDULED = re.compile(r'(\d{4})/(\d\d)/(\d\d)/payplanner_postgresql_\1\2\3_\d{6}_\d{3}_[0-9a-f]{32}_auto_(0000|0600|1200|1800)\.backup(.*)')


def manual_member(path):
    return path == MANUAL or path.startswith(MANUAL + '/')


def scheduled_sets(entries):
    slots = {}
    for name, row in entries.items():
        match = SCHEDULED.fullmatch(name)
        if not match:
            continue
        year, month, day, hour, suffix = match.groups()
        slot = datetime.datetime(int(year), int(month), int(day), int(hour[:2]))
        stem = name.removesuffix(suffix)
        group = slots.setdefault(slot, {})
        if suffix not in SUFFIXES or suffix in group or row['kind'] != 'file' or row['size'] <= 0:
            raise ValueError('Unexpected scheduled archive member')
        group[suffix] = stem
    for group in slots.values():
        if group.keys() != SUFFIXES or len(set(group.values())) != 1:
            raise ValueError('Incomplete scheduled archive set')
    return {slot: group[''] for slot, group in slots.items()}


# The verified December 5–12 delta contains 32 complete scheduled sets.
# After the last expires, keep that archive as independent historical coverage.
RETAINED_DELTA = '44e6e134127044d4276e668528c41af06c3b3dad3d43038cd2e562d2f224ee27'
RETAINED_MANIFEST = '1b53ad19f86f71cd58b2fe193c34befdecb4aa3801d3f6aeadd544456d4a61de'
RETAINED_PATHS = 'c266ec05a031f3523ac25629b3b498de03acbe17d2244c2706461d35867437e8'


def validate_retained_delta(records, current, previous_sha, delta_sha):
    if previous_sha != RETAINED_MANIFEST or delta_sha != RETAINED_DELTA:
        raise ValueError('Wrong retained recovery point')
    raw = (json.dumps(sorted(records), separators=(',', ':')) + '\n').encode('ascii')
    if hashlib.sha256(raw).hexdigest() != RETAINED_PATHS or any(type(i) is not int or i != 1 for i in records.values()):
        raise ValueError('Incomplete retained delta coverage')
    if records.keys() & current.keys() or min(scheduled_sets(current)) <= datetime.datetime(2026, 12, 12, 18):
        raise ValueError('Scheduled backup has not expired')


def validate_rotation(before, after):
    old, new = scheduled_sets(before), scheduled_sets(after)
    if len(new) != len(old) or not new or max(new) < max(old):
        raise ValueError('Scheduled retention window changed')
    times = sorted(new)
    if any(b - a != datetime.timedelta(hours=6) for a, b in zip(times, times[1:])):
        raise ValueError('Scheduled rotation gap')
    if any(new[t] != old[t] for t in old.keys() & new.keys()):
        raise ValueError('Substituted scheduled archive')
    # Match permissions and owners to the previously verified automatic backups.
    sample = old[max(old)]
    for slot, stem in new.items():
        if slot in old:
            continue
        pairs = [(stem + suffix, sample + suffix) for suffix in SUFFIXES]
        pairs.extend(('/'.join(stem.split('/')[:n]), '/'.join(sample.split('/')[:n])) for n in (1, 2, 3))
        for name, template in pairs:
            if name in before:
                continue
            if name not in after or any(after[name][k] != before[template][k]
                                        for k in ('kind', 'uid', 'gid', 'mode', 'xattrs')):
                raise ValueError('New scheduled archive metadata differs')
    # Keep the complete overlap. Only expired prefixes and new suffixes may differ.
    for source, target, groups in ((before, after, old), (after, before, new)):
        changed = source.keys() - target.keys()
        for path in changed:
            row = source[path]
            if source is before and manual_member(path):
                continue
            if row['kind'] == 'directory' and any(s.startswith(path + '/') for s in groups.values()):
                continue
            if row['kind'] != 'file' or not SCHEDULED.fullmatch(path):
                raise ValueError('Unexpected history addition or loss')
    changed_children = {n.rpartition('/')[0] or '.' for n in before.keys() ^ after.keys()}
    for path in before.keys() & after.keys():
        left, right = before[path], after[path]
        if left == right:
            continue
        if (left['kind'] != 'directory' or path not in changed_children
                or left['mtimeNs'] >= right['mtimeNs'] or {**left, 'mtimeNs': right['mtimeNs']} != right):
            raise ValueError('Existing history entry or metadata changed')


def validate_transfer(anchor_raw, entries):
    if hashlib.sha256(anchor_raw).hexdigest() != ORIGINAL_MANIFEST:
        raise ValueError('Unexpected original history manifest')
    original = json.loads(anchor_raw)['entries']
    manual = [row for row in original if manual_member(row['path'])]
    raw = (json.dumps(manual, ensure_ascii=True, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
    if len(manual) != 5 or hashlib.sha256(raw).hexdigest() != MANUAL_DIGEST:
        raise ValueError('Wrong manual archive contents')
    current = {row['path']: row for row in entries}
    if len(current) != len(entries) or any(manual_member(k) for k in current):
        raise ValueError('Manual archive must be completely absent')
    if any(row['kind'] == 'file' and row.get('nlink') != 1 for row in entries):
        raise ValueError('Unexpected source hardlink')
    validate_rotation({row['path']: row for row in original}, current)


def allowed_links(relative, nlink):
    return nlink == (3 if relative == KNOWN_HARDLINK else 1)


def identity(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid,
            s.st_size, s.st_nlink, s.st_mtime_ns, s.st_ctime_ns)


def attrs(fd):
    return {n: base64.b64encode(os.getxattr(fd, n)).decode('ascii')
            for n in sorted(os.listxattr(fd))}


def root_fd():
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | NOFOLLOW)
    try:
        for part in ROOT.strip('/').split('/'):
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def inventory(hash_files):
    entries, identities = [], {}

    def visit(fd, relative):
        before = os.fstat(fd)
        directory = stat.S_ISDIR(before.st_mode)
        if not directory and (not stat.S_ISREG(before.st_mode) or not allowed_links(relative, before.st_nlink)):
            raise ValueError('Unsupported history entry')
        extended = attrs(fd)
        entry = dict(path=relative, kind='directory' if directory else 'file',
                     mode=stat.S_IMODE(before.st_mode), uid=before.st_uid,
                     gid=before.st_gid, mtimeNs=before.st_mtime_ns, xattrs=extended)
        if directory:
            for name in sorted(os.listdir(fd)):
                child_relative = name if relative == '.' else relative + '/' + name
                s = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if not (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode)):
                    raise ValueError('Unsupported history entry')
                if stat.S_ISREG(s.st_mode) and not allowed_links(child_relative, s.st_nlink):
                    raise ValueError('Hardlinked history file')
                flags = os.O_RDONLY | NOFOLLOW | os.O_NONBLOCK
                if stat.S_ISDIR(s.st_mode):
                    flags |= os.O_DIRECTORY
                child = os.open(name, flags, dir_fd=fd)
                try:
                    if identity(os.fstat(child)) != identity(s):
                        raise ValueError('History identity changed before read')
                    visit(child, child_relative)
                    if identity(os.stat(name, dir_fd=fd, follow_symlinks=False)) != identity(s):
                        raise ValueError('History path changed during read')
                finally:
                    os.close(child)
        else:
            entry.update(size=before.st_size, nlink=before.st_nlink)
            if hash_files:
                digest = hashlib.sha256()
                total = 0
                while True:
                    block = os.read(fd, 1024 * 1024)
                    if not block:
                        break
                    total += len(block)
                    digest.update(block)
                if total != before.st_size:
                    raise ValueError('History length changed during hash')
                entry['sha256'] = digest.hexdigest()
        if identity(os.fstat(fd)) != identity(before) or attrs(fd) != extended:
            raise ValueError('History metadata changed during read')
        identities[relative] = identity(before)
        entries.append(entry)

    fd = root_fd()
    try:
        root_identity = identity(os.fstat(fd))
        visit(fd, '.')
        if identity(os.lstat(ROOT)) != root_identity:
            raise ValueError('History root changed')
    finally:
        os.close(fd)
    return sorted(entries, key=lambda e: e['path']), identities


def manifest_bytes(profile=None):
    first, first_ids = inventory(True)
    hardlinks = [(e['path'], e['nlink']) for e in first if e['kind'] == 'file' and e['nlink'] != 1]
    if profile == PROFILE:
        if hardlinks or any(manual_member(row['path']) for row in first):
            raise ValueError('Transferred directory or hardlinks present')
    elif profile is not None or hardlinks != [(KNOWN_HARDLINK, 3)]:
        raise ValueError('Exact known historical hardlink record required')
    second, second_ids = inventory(False)
    if [{k: v for k, v in e.items() if k != 'sha256'} for e in first] != second or first_ids != second_ids:
        raise ValueError('Complete history metadata inventory changed')
    return (json.dumps(dict(schemaVersion=1, root=ROOT, entries=first), ensure_ascii=True,
                       sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')


def main():
    if len(sys.argv) != 2 and (len(sys.argv) != 3 or sys.argv[2] != '--' + PROFILE):
        raise ValueError('Expected OUTPUT.json or --stdout and optional reviewed profile')
    output = sys.argv[1]
    data = manifest_bytes(PROFILE if len(sys.argv) == 3 else None)
    if output == '--stdout':
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
        return
    parent = os.path.realpath(os.path.dirname(os.path.abspath(output)))
    target = os.path.join(parent, os.path.basename(output))
    if os.path.commonpath([ROOT, target]) == ROOT:
        raise ValueError('Output must be outside immutable history')
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('history-proof failed: ' + type(error).__name__, file=sys.stderr)
        sys.exit(1)
