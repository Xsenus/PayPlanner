"""Lossless transport for the native stopped TAR. Never admits a backup."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import sys
import zlib

MAGIC = b'PP-TAR-1\n'
ENTRY = struct.Struct('!32sQI')
LENGTH = struct.Struct('!I')
MIN_CHUNK = 8192
MAX_CHUNK = 256 * 1024
MAX_INDEX = 16 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def chunks(source):
    # TAR is 512-byte aligned. Content boundaries resynchronise after a changed
    # header, insertion or reorder. CRC chooses cuts only, never byte identity.
    part = bytearray()
    while block := source.read(512):
        part.extend(block)
        if len(part) >= MAX_CHUNK or (len(part) >= MIN_CHUNK and zlib.crc32(block) % 64 == 0):
            yield bytes(part)
            part.clear()
    if part:
        yield bytes(part)


def regular(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and path.resolve(strict=True) == path,
            'Expected a private ordinary file')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def build_index(source, expected_sha, target):
    before = regular(source)
    total = hashlib.sha256()
    offset = 0
    entries = {}
    with source.open('rb', buffering=1024 * 1024) as archive:
        for block in chunks(archive):
            total.update(block)
            entries.setdefault(hashlib.sha256(block).digest(), (offset, len(block)))
            offset += len(block)
            require(len(entries) * ENTRY.size <= MAX_INDEX, 'Reference index too large')
    require(offset > 0 and offset == before[2] and before == regular(source)
            and total.hexdigest() == expected_sha, 'Previous recovery archive differs')
    with target.open('xb') as output:
        for key, (position, size) in entries.items():
            output.write(ENTRY.pack(key, position, size))
        output.flush()
        os.fsync(output.fileno())


def load_index(path, pin):
    require(0 < regular(path)[2] <= MAX_INDEX, 'Invalid reference index size')
    with path.open('rb') as stream:
        raw = stream.read(MAX_INDEX + 1)
    require(len(raw) <= MAX_INDEX and len(raw) % ENTRY.size == 0
            and hashlib.sha256(raw).hexdigest() == pin, 'Reference index changed')
    result = {}
    for key, offset, size in ENTRY.iter_unpack(raw):
        require(key not in result and 0 < size <= MAX_CHUNK, 'Invalid reference block')
        result[key] = (offset, size)
    return result


def send(source, output, index):
    output.write(MAGIC)
    original = hashlib.sha256()
    for block in chunks(source):
        original.update(block)
        key = hashlib.sha256(block).digest()
        if key in index:
            output.write(b'R' + key)
        else:
            output.write(b'N' + LENGTH.pack(len(block)))
            output.write(block)
    output.write(b'Z' + original.digest())
    output.flush()


def exact(stream, length):
    data = stream.read(length)
    require(len(data) == length, 'Truncated stopped transfer')
    return data


def reconstruct(stream, reference, index, output, limit):
    require(exact(stream, len(MAGIC)) == MAGIC, 'Unexpected stopped transfer')
    actual = hashlib.sha256()
    size = reused = 0
    while True:
        tag = exact(stream, 1)
        if tag == b'Z':
            require(size > 0 and actual.digest() == exact(stream, 32) and not stream.read(1),
                    'Native TAR digest or termination differs')
            return {'bytes': size, 'reusedBytes': reused, 'sha256': actual.hexdigest()}
        if tag == b'R':
            key = exact(stream, 32)
            require(key in index, 'Unknown reference block')
            position, count = index[key]
            reference.seek(position)
            block = exact(reference, count)
            require(hashlib.sha256(block).digest() == key, 'Reference data differs')
            reused += count
        else:
            require(tag == b'N', 'Unknown stopped transfer record')
            count, = LENGTH.unpack(exact(stream, LENGTH.size))
            require(0 < count <= MAX_CHUNK, 'Invalid literal length')
            block = exact(stream, count)
        size += count
        require(size <= limit, 'Stopped TAR exceeds reservation')
        actual.update(block)
        require(output.write(block) == count, 'Incomplete stopped TAR write')


def rebuild(reference, index, compressed, archive, limit):
    before = regular(reference)
    regular(compressed)
    with reference.open('rb', buffering=1024 * 1024) as old, gzip.open(compressed, 'rb') as stream:
        with archive.open('xb') as output:
            result = reconstruct(stream, old, index, output, limit)
            output.flush()
            os.fsync(output.fileno())
    require(regular(reference) == before and regular(archive)[2] == result['bytes'], 'Archive changed during reconstruction')
    return result


def main(args):
    mode, index_file, digest, *rest = args
    index = Path(index_file)
    if mode == 'index':
        source, = rest
        build_index(Path(source), digest, index)
    elif mode == 'send' and not rest:
        send(sys.stdin.buffer, sys.stdout.buffer, load_index(index, digest))
    elif mode == 'rebuild':
        source, compressed, archive, limit = rest
        print(json.dumps(rebuild(Path(source), load_index(index, digest), Path(compressed), Path(archive), int(limit))))
    else:
        raise ValueError('Invalid stopped transfer command')


if __name__ == '__main__':
    main(sys.argv[1:])
