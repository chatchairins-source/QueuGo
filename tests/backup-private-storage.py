"""Exercise private backup destination and encrypted-only upload without network."""
import contextlib
import hashlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = (ROOT / ".github/workflows/backup-restore-drill.yml").read_text()


def program(step):
    block = WORKFLOW.split("- name: " + step, 1)[1].split("\n      - name:", 1)[0]
    body = block.split("python3 - <<'PY'\n", 1)[1].split("\n          PY", 1)[0]
    return "\n".join(line[10:] if line.startswith(" " * 10) else line for line in body.splitlines())


class Response(io.BytesIO):
    status = 200


class PrivateBackupTest(unittest.TestCase):
    def test_private_bucket_guard(self):
        code = program("Require a private backup destination")
        for public in (False, True):
            with self.subTest(public=public), patch.dict(os.environ, {
                "QG_SUPABASE_URL": "https://pkypiqhlrmzocysgeqew.supabase.co",
                "QG_SUPABASE_SERVICE_ROLE_KEY": "isolated-fixture-only"
            }), patch.object(urllib.request, "urlopen", return_value=Response(
                ('{"id":"queuego-native-release-evidence","public":' +
                 str(public).lower() + ',"allowed_mime_types":["application/zip"]}').encode())):
                with contextlib.redirect_stdout(io.StringIO()):
                    if public:
                        with self.assertRaises(SystemExit):
                            exec(compile(code, "<bucket-preflight>", "exec"), {})
                    else:
                        exec(compile(code, "<bucket-preflight>", "exec"), {})

    def test_ciphertext_only_upload_and_readback(self):
        code = program("Retain and read back encrypted backup in existing private Storage")
        for corrupt in (False, True):
            with self.subTest(corrupt=corrupt), tempfile.TemporaryDirectory() as tmp:
                original = Path.cwd()
                try:
                    os.chdir(tmp)
                    Path("fixture.tar.gz.enc").write_bytes(b"encrypted-fixture-not-real-data")
                    Path("fixture.tar.gz.enc.sha256").write_text("fixture checksum")
                    Path("data.sql").write_text("PRIVATE SENTINEL MUST NEVER BE UPLOADED")
                    uploaded = []
                    def request(req, timeout):
                        self.assertTrue(req.full_url.startswith(
                            "https://pkypiqhlrmzocysgeqew.supabase.co/storage/v1/object/queuego-native-release-evidence/backups/123/"))
                        if req.get_method() == "POST":
                            self.assertEqual(req.get_header("X-upsert"), "false")
                            with zipfile.ZipFile(io.BytesIO(req.data)) as archive:
                                self.assertEqual(set(archive.namelist()),
                                    {"fixture.tar.gz.enc", "fixture.tar.gz.enc.sha256"})
                            self.assertNotIn(b"PRIVATE SENTINEL", req.data)
                            uploaded.append(req.data)
                            return Response(b"{}")
                        return Response(b"corrupt" if corrupt else uploaded[0])
                    with patch.dict(os.environ, {
                        "QG_BACKUP_ARTIFACT": "fixture",
                        "QG_SUPABASE_URL": "https://pkypiqhlrmzocysgeqew.supabase.co",
                        "QG_SUPABASE_SERVICE_ROLE_KEY": "isolated-fixture-only",
                        "GITHUB_RUN_ID": "123", "GITHUB_STEP_SUMMARY": str(Path(tmp) / "summary")
                    }), patch.object(urllib.request, "urlopen", side_effect=request), contextlib.redirect_stdout(io.StringIO()):
                        if corrupt:
                            with self.assertRaises(SystemExit):
                                exec(compile(code, "<private-retention>", "exec"), {})
                            self.assertFalse(Path("summary").exists())
                        else:
                            exec(compile(code, "<private-retention>", "exec"), {})
                            self.assertIn(hashlib.sha256(uploaded[0]).hexdigest(), Path("summary").read_text())
                finally:
                    os.chdir(original)


if __name__ == "__main__":
    unittest.main()
