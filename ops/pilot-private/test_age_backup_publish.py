"""Local helper regression checks only; no database, encryption or secrets.

Run from the checkout with:
python3 -m unittest discover -s ops/pilot-private -p test_age_backup_publish.py -v
"""
import ast
import hashlib
import os
import stat
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, call

# Load only the actual helper definitions. Do not import the
# operational script (which requires psycopg and reads private inventory SQL).
SOURCE = Path(__file__).with_name("age-backup-restore.py")
wanted = {"require", "fsync_path", "publish_backup", "sha",
          "pinned_backup_parameters", "backup_child_env", "inventory", "restore"}
definitions = [node for node in ast.parse(SOURCE.read_text()).body
               if isinstance(node, ast.FunctionDef) and node.name in wanted]
assert {node.name for node in definitions} == wanted
constants = {n.targets[0].id: ast.literal_eval(n.value)
             for n in ast.parse(SOURCE.read_text()).body
             if isinstance(n, ast.Assign) and len(n.targets) == 1
             and isinstance(n.targets[0], ast.Name)
             and n.targets[0].id in {"PRODUCTION_HOST", "READONLY"}}
namespace = {"os": os, "hashlib": hashlib, "stat": stat, "INVENTORY": "base inventory fixture", **constants}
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



class RestoreLabelTests(unittest.TestCase):
    def test_symlink_to_another_private_backup_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            backup = root / "first-drill"
            backup.mkdir(mode=0o700)
            (root / "second-drill").symlink_to(backup, target_is_directory=True)
            args = SimpleNamespace(label="second-drill")
            with self.assertRaisesRegex(RuntimeError, "Invalid backup directory"):
                namespace["restore"](args, root)

    def test_direct_label_continues_to_file_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "first-drill").mkdir(mode=0o700)
            args = SimpleNamespace(label="first-drill")
            with self.assertRaisesRegex(RuntimeError, "Backup file must remain private"):
                namespace["restore"](args, root)


class BackupEndpointTests(unittest.TestCase):
    class Info:
        host = constants["PRODUCTION_HOST"]
        port = 5432
        dbname = "fixture"
        user = "fixture_reader"

        def get_parameters(self):
            return {"service": "other", "hostaddr": "127.0.0.1",
                    "password": "test-placeholder", "options": "-c unsafe=on",
                    "sslmode": "disable", "passfile": "/private/fixture-pass",
                    "sslrootcert": "/private/fixture-ca"}

    def test_pins_verified_endpoint_and_safe_options(self):
        endpoint = namespace["pinned_backup_parameters"](self.Info())
        self.assertEqual(endpoint["host"], constants["PRODUCTION_HOST"])
        self.assertEqual(endpoint["port"], "5432")
        self.assertEqual(endpoint["dbname"], "fixture")
        self.assertEqual(endpoint["user"], "fixture_reader")
        self.assertEqual(endpoint["sslmode"], "verify-full")
        self.assertEqual(endpoint["options"], constants["READONLY"])
        self.assertEqual(endpoint["passfile"], "/private/fixture-pass")
        self.assertEqual(endpoint["sslrootcert"], "/private/fixture-ca")
        self.assertFalse({"service", "hostaddr", "password"} & endpoint.keys())

    def test_rejects_other_host_and_multiple_ports(self):
        info = self.Info()
        info.host = "example.invalid"
        with self.assertRaises(RuntimeError):
            namespace["pinned_backup_parameters"](info)
        info.host = constants["PRODUCTION_HOST"]
        info.port = "5432,5433"
        with self.assertRaises(RuntimeError):
            namespace["pinned_backup_parameters"](info)

    def test_removes_libpq_environment_overrides(self):
        self.assertEqual(namespace["backup_child_env"]({
            "PGHOST": "other", "PGHOSTADDR": "127.0.0.1", "PGSERVICE": "other",
            "PGOPTIONS": "other", "PGPASSWORD": "test-placeholder",
            "PGPASSFILE": "/private/fixture", "PATH": "/usr/bin"}), {"PATH": "/usr/bin"})


class BackupInventoryTests(unittest.TestCase):
    def test_includes_generic_stock_count_in_backup_and_restore_inventory(self):
        connection = MagicMock()
        cursor = connection.cursor.return_value.__enter__.return_value
        for reservation_count in (0, 3):
            with self.subTest(reservation_count=reservation_count):
                cursor.reset_mock()
                cursor.fetchone.side_effect = [({"public.products": 7},), (reservation_count,)]
                self.assertEqual(namespace["inventory"](connection), {
                    "public.products": 7,
                    "public.pos_inventory_reservations": reservation_count,
                })
                self.assertEqual(cursor.execute.call_args_list, [
                    call(namespace["INVENTORY"]),
                    call("SELECT count(*) FROM public.pos_inventory_reservations"),
                ])

    def test_rejects_invalid_generic_stock_count(self):
        connection = MagicMock()
        cursor = connection.cursor.return_value.__enter__.return_value
        for invalid_count in (None, -1):
            with self.subTest(invalid_count=invalid_count):
                cursor.fetchone.side_effect = [({"public.products": 7},), (invalid_count,)]
                with self.assertRaises(RuntimeError):
                    namespace["inventory"](connection)


if __name__ == "__main__":
    unittest.main()
