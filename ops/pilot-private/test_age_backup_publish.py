"""Local filesystem regression checks only; no database, encryption or secrets.

Run from the checkout with:
python3 -m unittest discover -s ops/pilot-private -p test_age_backup_publish.py -v
"""
import ast
import hashlib
import os
import tempfile
import unittest
from pathlib import Path

# Load only the actual filesystem helper definitions. Do not import the
# operational script (which requires psycopg and reads private inventory SQL).
SOURCE = Path(__file__).with_name("age-backup-restore.py")
wanted = {"require", "fsync_path", "publish_backup", "sha"}
definitions = [node for node in ast.parse(SOURCE.read_text()).body
               if isinstance(node, ast.FunctionDef) and node.name in wanted]
assert {node.name for node in definitions} == wanted
namespace = {"os": os, "hashlib": hashlib}
exec(compile(ast.Module(body=definitions, type_ignores=[]), str(SOURCE), "exec"), namespace)
publish_backup = namespace["publish_backup"]
sha = namespace["sha"]


class PublishTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.pending = self.root / ".pending"
        self.pending.mkdir(mode=0o700)
        self.target = self.root / "drill"
        self.dump = self.pending / "database.dump.age"
        self.inventory = self.pending / "inventory.json.age"
        self.dump.write_bytes(b"fixture-dump")
        self.inventory.write_bytes(b"fixture-inventory")

    def test_complete_pair_published(self):
        digest = sha(self.dump)
        publish_backup(self.pending, self.target)
        self.assertFalse(self.pending.exists())
        self.assertEqual(sha(self.target / self.dump.name), digest)
        self.assertEqual((self.target / self.inventory.name).read_bytes(), b"fixture-inventory")

    def test_missing_inventory(self):
        self.inventory.unlink()
        with self.assertRaises(RuntimeError):
            publish_backup(self.pending, self.target)
        self.assertFalse(self.target.exists())

    def test_empty_dump(self):
        self.dump.write_bytes(b"")
        with self.assertRaises(RuntimeError):
            publish_backup(self.pending, self.target)
        self.assertFalse(self.target.exists())

    def test_symlink_rejected(self):
        self.dump.unlink()
        self.dump.symlink_to(self.inventory)
        with self.assertRaises(RuntimeError):
            publish_backup(self.pending, self.target)
        self.assertFalse(self.target.exists())

    def test_existing_backup_preserved(self):
        self.target.mkdir()
        marker = self.target / "original"
        marker.write_bytes(b"original")
        with self.assertRaises(RuntimeError):
            publish_backup(self.pending, self.target)
        self.assertEqual(marker.read_bytes(), b"original")

    def test_unexpected_file_rejected(self):
        (self.pending / "extra").write_bytes(b"unexpected")
        with self.assertRaises(RuntimeError):
            publish_backup(self.pending, self.target)
        self.assertFalse(self.target.exists())


if __name__ == "__main__":
    unittest.main()
