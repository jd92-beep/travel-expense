"""The native template must be exactly the reviewed tree, including binary blobs."""
import hashlib
import importlib.util
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('stage', Path(__file__).with_name('stage-android.py'))
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)


class TemplateTests(unittest.TestCase):
    def test_byte_exact_template(self):
        listing = stage.git('ls-tree', '-rz', stage.SHELL, '--', 'app-compact/android',
                            'app-compact/capacitor.config.ts')
        expected = {}
        for line in listing.rstrip(b'\0').split(b'\0'):
            header, name = line.split(b'\t', 1)
            mode, kind, oid = header.split()
            self.assertEqual(kind, b'blob')
            expected[name.decode()] = (oid.decode(), mode == b'100755')
        with tempfile.TemporaryDirectory() as root:
            with patch.object(stage, 'git', wraps=stage.git) as calls:
                stage.stage_template(Path(root))
                self.assertEqual(calls.call_count, 2)
            actual = {}
            for path in Path(root).rglob('*'):
                if path.is_file():
                    data = path.read_bytes()
                    header = b'blob %d\0' % len(data)
                    oid = hashlib.sha1(header + data, usedforsecurity=False).hexdigest()
                    actual[path.relative_to(root).as_posix()] = (oid, bool(path.stat().st_mode & stat.S_IXUSR))
            self.assertEqual(actual, expected)
            self.assertTrue(actual['app-compact/android/gradlew'][1])

    def test_malformed_template_never_writes_a_file(self):
        for entry, response in [
            (b'100644 blob x\t../outside', b''),
            (b'120000 blob x\tapp-compact/android/shortcut', b''),
            (b'100644 blob x\tapp-compact/android/file', b'y blob 1\na\n'),
            (b'100644 blob x\tapp-compact/android/file', b'x blob 5\na\n'),
        ]:
            with tempfile.TemporaryDirectory() as root, patch.object(stage, 'git', side_effect=[entry, response]):
                with self.assertRaises(ValueError):
                    stage.stage_template(Path(root))
                self.assertEqual(list(Path(root).iterdir()), [])


if __name__ == '__main__':
    unittest.main()
