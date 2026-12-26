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
        import importlib.util
        import json
        spec = importlib.util.spec_from_file_location('retention', ROOT / 'ops/retain-private-backup.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for corrupt in (False, True):
            with self.subTest(corrupt=corrupt), tempfile.TemporaryDirectory() as tmp:
                archive = Path(tmp) / 'encrypted.zip'
                expected = b'encrypted-only-fixture' * 50
                archive.write_bytes(expected)
                stored = {}
                def request(req, timeout):
                    self.assertTrue(req.full_url.startswith(
                        'https://pkypiqhlrmzocysgeqew.supabase.co/storage/v1/object/queuego-native-release-evidence/backups/123/fixture/'))
                    if req.get_method() == 'POST':
                        self.assertEqual(req.get_header('X-upsert'), 'false')
                        self.assertLess(len(req.data), 5 * 1024 * 1024)
                        self.assertEqual(req.get_header('Content-type'), 'application/zip')
                        stored[req.full_url] = req.data
                        return Response(b'{}')
                    return Response(b'corrupt' if corrupt else stored[req.full_url])
                with patch.object(urllib.request, 'urlopen', side_effect=request):
                    if corrupt:
                        with self.assertRaises(ValueError):
                            module.retain(archive, 'backups/123/fixture', 'isolated-key', chunk_bytes=100)
                        self.assertFalse(any(u.endswith('/manifest.zip') for u in stored))
                    else:
                        receipt = module.retain(archive, 'backups/123/fixture', 'isolated-key', chunk_bytes=100)
                        self.assertGreater(len(receipt['parts']), 1)
                        recovered = b''
                        for part in receipt['parts']:
                            payload = next(v for u,v in stored.items() if u.endswith('/'+part['name']))
                            with zipfile.ZipFile(io.BytesIO(payload)) as zipped:
                                self.assertEqual(zipped.namelist(), [part['member']])
                                recovered += zipped.read(part['member'])
                        self.assertEqual(recovered, expected)
                        self.assertEqual(receipt['sha256'], hashlib.sha256(expected).hexdigest())
                        manifest_zip = next(v for u,v in stored.items() if u.endswith('/manifest.zip'))
                        with zipfile.ZipFile(io.BytesIO(manifest_zip)) as zipped:
                            self.assertEqual(json.loads(zipped.read('manifest.json')), receipt)


if __name__ == "__main__":
    unittest.main()
