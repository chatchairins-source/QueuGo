import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile
from recover_audited_inputs import recover, INPUTS

class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.archive = self.root / "inputs.zip"
        self.target = self.root / "target"
        self.files = {name: name.encode() for name in INPUTS}
        self.hashes = {name: hashlib.sha256(data).hexdigest() for name, data in self.files.items()}

    def pack(self, files):
        with zipfile.ZipFile(self.archive, "w") as z:
            for name, data in files.items():
                z.writestr(name, data)
        return self.archive.stat().st_size, hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def test_exact_bytes_only(self):
        size, digest = self.pack(self.files)
        recover(self.archive, self.target, size, digest, self.hashes)
        self.assertEqual({p.name: p.read_bytes() for p in self.target.iterdir()}, self.files)

    def test_outer_digest(self):
        size, _ = self.pack(self.files)
        with self.assertRaisesRegex(ValueError, "artifact SHA-256"):
            recover(self.archive, self.target, size, "0" * 64, self.hashes)
        self.assertFalse(self.target.exists())

    def test_inner_digest(self):
        size, digest = self.pack({**self.files, "baseline.pom": b"wrong"})
        with self.assertRaisesRegex(ValueError, "dependency SHA-256"):
            recover(self.archive, self.target, size, digest, self.hashes)
        self.assertFalse(self.target.exists())

    def test_unexpected_path(self):
        size, digest = self.pack({**self.files, "../escape": b"x"})
        with self.assertRaisesRegex(ValueError, "unexpected entries"):
            recover(self.archive, self.target, size, digest, self.hashes)
        self.assertFalse(self.target.exists())
        self.assertFalse((self.root / "escape").exists())

    def test_nonempty_destination(self):
        size, digest = self.pack(self.files)
        self.target.mkdir()
        (self.target / "sentinel").write_bytes(b"keep")
        with self.assertRaisesRegex(ValueError, "must be empty"):
            recover(self.archive, self.target, size, digest, self.hashes)
        self.assertEqual(list(self.target.iterdir()), [self.target / "sentinel"])

if __name__ == "__main__":
    unittest.main()
