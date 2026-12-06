import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

UNPACK = Path(__file__).resolve().parents[1] / 'ops' / 'unpack-backup-drill.py'


class ArchiveRestoreTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.inputs = {
            'roles.sql': b'-- synthetic role\n',
            'schema.sql': b'CREATE TABLE fixture(id integer);\n',
            'data.sql': b'INSERT INTO fixture VALUES (1);\n',
            'history-schema.sql': b'-- synthetic history schema\n',
            'history-data.sql': b'-- synthetic history data\n',
            'source-migration-manifest.json': b'{"version_count":1}\n',
            'source-inventory.json': b'{"fixture":1}\n',
            'storage-manifest.json': b'{"buckets":[],"objects":[]}\n',
        }
        self.inputs['core.sha256'] = ''.join(
            f'{hashlib.sha256(contents).hexdigest()}  {name}\n'
            for name, contents in self.inputs.items()
        ).encode('ascii')

    def archive(self, files, extra=None):
        output = self.root / 'verify.tar.gz'
        with tarfile.open(output, 'w:gz') as archive:
            directory = tarfile.TarInfo('./storage')
            directory.type = tarfile.DIRTYPE
            archive.addfile(directory)
            for name, contents in files.items():
                member = tarfile.TarInfo('./' + name)
                member.size = len(contents)
                archive.addfile(member, io.BytesIO(contents))
            if extra is not None:
                archive.addfile(extra)
        return output

    def verify(self, archive):
        return subprocess.run(
            [sys.executable, str(UNPACK), str(archive), str(self.root / 'restore-input')],
            capture_output=True, text=True,
        )

    def test_reads_only_the_decrypted_archive(self):
        plaintext = self.archive(self.inputs)
        encrypted = self.root / 'backup.tar.gz.enc'
        shell_env = {**os.environ, 'QG_TEST_ARCHIVE_PASSWORD': 'synthetic-test-only-password'}
        args = ['openssl', 'enc', '-aes-256-cbc', '-pbkdf2', '-iter', '250000',
                '-md', 'sha256', '-pass', 'env:QG_TEST_ARCHIVE_PASSWORD']
        subprocess.run(args + ['-salt', '-in', str(plaintext), '-out', str(encrypted)], env=shell_env, check=True)
        plaintext.unlink()
        subprocess.run(args + ['-d', '-in', str(encrypted), '-out', str(plaintext)], env=shell_env, check=True)
        self.assertEqual(self.verify(plaintext).returncode, 0)
        self.assertEqual((self.root / 'restore-input' / 'data.sql').read_bytes(), self.inputs['data.sql'])

    def test_missing_manifest_fails(self):
        self.assertNotEqual(self.verify(self.archive({'placeholder.txt': b'placeholder'})).returncode, 0)

    def test_modified_input_fails(self):
        self.assertNotEqual(self.verify(self.archive({**self.inputs, 'data.sql': b'SELECT 1;'})).returncode, 0)

    def test_symbolic_link_fails(self):
        link = tarfile.TarInfo('storage/link')
        link.type = tarfile.SYMTYPE
        link.linkname = '../roles.sql'
        self.assertNotEqual(self.verify(self.archive(self.inputs, link)).returncode, 0)


if __name__ == '__main__':
    unittest.main()
