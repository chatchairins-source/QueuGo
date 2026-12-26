"""No real credentials or network access."""
import importlib.util
from pathlib import Path
import unittest
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("connection", ROOT / "ops/normalize-backup-connection.py")
connection = importlib.util.module_from_spec(spec)
spec.loader.exec_module(connection)


class ConnectionTest(unittest.TestCase):
    def test_special_password_roundtrip(self):
        for password in ("synthetic!#@%$only", "synthetic:slash/plus+only"):
            result = urlsplit(connection.normalize(password))
            self.assertEqual(unquote(result.password), password)
            self.assertEqual(result.hostname, connection.HOST)
            self.assertEqual(result.query, "sslmode=require")

    def test_preserve_uri_password_and_reject_other_projects(self):
        uri = "postgresql://postgres:synthetic%23%40only@db." + connection.PROJECT + ".supabase.co:5432/postgres"
        result = urlsplit(connection.normalize(uri))
        self.assertEqual(unquote(result.password), "synthetic#@only")
        for value in ("", "postgresql://postgres:fixture@db.other.supabase.co/postgres",
                      "postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db." + connection.PROJECT + ".supabase.co/postgres",
                      "https://example.invalid"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                connection.normalize(value)


if __name__ == "__main__":
    unittest.main()
