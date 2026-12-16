import gzip
import hashlib
import io
from pathlib import Path
import runpy
import tempfile
import unittest

delta = runpy.run_path(str(Path(__file__).with_name('deploy-stopped-delta.py')))


def sha(data):
    return hashlib.sha256(data).hexdigest()


class StoppedTransfer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name).resolve(strict=True)
        self.reference = self.folder / 'prior.tar'
        self.index = self.folder / 'chunks'
        self.wire = self.folder / 'wire.gz'
        self.archive = self.folder / 'current.tar'
        self.block = b'a' * delta['MAX_CHUNK']
        self.data = self.block + b'old end'
        self.reference.write_bytes(self.data)
        delta['build_index'](self.reference, sha(self.data), self.index)
        self.lookup = delta['load_index'](self.index, sha(self.index.read_bytes()))

    def send(self, native):
        payload = io.BytesIO()
        delta['send'](io.BytesIO(native), payload, self.lookup)
        return payload.getvalue()

    def rebuild(self, size):
        return delta['rebuild'](self.reference, self.lookup, self.wire, self.archive, size)

    def test_independent_reordered_repeated_and_new_bytes(self):
        native = b'new' * delta['MAX_CHUNK'] + self.block * 2 + b'\x00\xff'
        self.wire.write_bytes(gzip.compress(self.send(native)))
        report = self.rebuild(len(native))
        self.assertEqual(report['bytes'], len(native))
        self.assertEqual(report['sha256'], sha(native))
        self.assertEqual(report['reusedBytes'], 2 * len(self.block))
        self.assertEqual(self.archive.read_bytes(), native)
        with self.assertRaises(FileExistsError):
            self.rebuild(len(native))
        self.assertEqual(self.reference.read_bytes(), self.data)

    def test_without_matches_every_byte_is_literal(self):
        native = bytes(range(256)) * 17
        self.wire.write_bytes(gzip.compress(self.send(native)))
        self.assertEqual(self.rebuild(len(native))['reusedBytes'], 0)
        self.assertEqual(self.archive.read_bytes(), native)

    def test_corrupt_reference_or_index_cannot_supply_a_block(self):
        with self.assertRaises(ValueError):
            delta['build_index'](self.reference, '0' * 64, self.folder / 'untrusted')
        with self.assertRaises(ValueError):
            delta['load_index'](self.index, '0' * 64)
        self.wire.write_bytes(gzip.compress(self.send(self.data)))
        self.reference.write_bytes(b'X' + self.data[1:])
        with self.assertRaisesRegex(ValueError, 'Reference data differs'):
            self.rebuild(len(self.data))

    def test_corrupt_gzip_is_not_a_transfer(self):
        self.wire.write_bytes(gzip.compress(self.send(self.data))[:-1])
        with self.assertRaises((OSError, EOFError)):
            self.rebuild(len(self.data))

    def test_unknown_truncated_oversized_or_trailing_records_fail_closed(self):
        magic = delta['MAGIC']
        good = self.send(self.data)
        for bad in [b'', b'?' + good[1:], magic + b'R' + bytes(32), magic + b'X', good[:-1],
                    good[:-1] + bytes([good[-1] ^ 1]), good + b'\0', self.send(b''),
                    magic + b'N' + delta['LENGTH'].pack(delta['MAX_CHUNK'] + 1),
                    self.send(b'abc').replace(b'abc', b'def')]:
            with self.subTest(length=len(bad)), self.assertRaises(ValueError):
                delta['reconstruct'](io.BytesIO(bad), io.BytesIO(self.data), self.lookup, io.BytesIO(), len(self.data))
        with self.assertRaisesRegex(ValueError, 'exceeds reservation'):
            delta['reconstruct'](io.BytesIO(good), io.BytesIO(self.data), self.lookup, io.BytesIO(), len(self.data) - 1)


if __name__ == '__main__':
    unittest.main()
