"""Collector unit fixtures only; never generate or claim signed artifacts."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

PATH = Path(__file__).resolve().parent / "verify-play-testing-aab.py"
if not PATH.is_file():
    PATH = Path(__file__).resolve().parents[1] / "native-android/qa/verify-play-testing-aab.py"
SPEC = importlib.util.spec_from_file_location("play_testing_aab", PATH)
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = "a" * 40
        env = {"GITHUB_SHA": self.source, "QG_ANDROID_SIGNING_CERT_SHA256": "b" * 64,
               "QG_PLAY_TESTING_CERTIFICATION_RUN_ID": "123", "QG_NATIVE_VERSION_NAME": "1.2.3",
               "GITHUB_RUN_ID": "456"}
        for role, filename in gate.ROLES.items():
            env[f"QG_{role.upper()}_VERSION_CODE"] = "99"
            folder = self.root / "input" / role
            folder.mkdir(parents=True)
            aab = folder / filename
            aab.write_bytes(("UNIT FIXTURE NOT A SIGNED BUNDLE:" + role).encode())
            manifest = {"scope": gate.SCOPE, "production_certified": False,
                        "testing_project_ref": gate.PROJECT, "source_sha": self.source,
                        "certification_run_id": "123", "role": role, "file": filename,
                        "application_id": "com.queuego." + role, "version_name": "1.2.3",
                        "version_code": 99, "signing_certificate_sha256": "b" * 64,
                        "bytes": aab.stat().st_size, "sha256": gate.native.sha256(aab),
                        "jarsigner_verified": True, "bundletool_validated": True,
                        "aab_non_debuggable": True, "aab_page_alignment_16kb": True}
            (folder / "ROLE-MANIFEST.json").write_text(json.dumps(manifest))
        self.enterContext(patch.dict(os.environ, env))
        self.enterContext(patch.object(gate.native, "run", return_value=self.source))

    def collect(self):
        gate.collect(self.root / "input", self.root / "out")

    def test_three_role_manifest(self):
        self.collect()
        result = json.loads((self.root / "out/PLAY-UPLOAD-MANIFEST.json").read_text())
        self.assertEqual(set(result["apps"]), set(gate.ROLES))
        self.assertFalse(result["production_certified"])
        self.assertEqual(len((self.root / "out/SHA256SUMS.txt").read_text().splitlines()), 3)

    def test_digest_mismatch_refused(self):
        (self.root / "input/rider/QueueRider-release.aab").write_bytes(b"modified")
        with self.assertRaises(ValueError):
            self.collect()

    def test_missing_role_refused(self):
        (self.root / "input/merchant/ROLE-MANIFEST.json").unlink()
        with self.assertRaises(FileNotFoundError):
            self.collect()

    def test_production_claim_refused(self):
        p = self.root / "input/customer/ROLE-MANIFEST.json"
        doc = json.loads(p.read_text())
        doc["production_certified"] = True
        p.write_text(json.dumps(doc))
        with self.assertRaises(ValueError):
            self.collect()

    def test_manifest_metadata_accepts_non_debuggable_testing_release(self):
        xml = """<manifest xmlns:android="http://schemas.android.com/apk/res/android"
            package="com.queuego.customer" android:versionCode="99" android:versionName="1.2.3">
            <uses-sdk android:targetSdkVersion="36"/>
            <application android:debuggable="false"/>
        </manifest>"""
        result = gate.verify_manifest_metadata(xml, "customer", "99", "1.2.3")
        self.assertTrue(result["aab_non_debuggable"])
        self.assertEqual(result["aab_target_sdk"], 36)

    def test_manifest_metadata_rejects_debuggable_or_wrong_identity(self):
        base = """<manifest xmlns:android="http://schemas.android.com/apk/res/android"
            package="com.queuego.customer" android:versionCode="99" android:versionName="1.2.3">
            <uses-sdk android:targetSdkVersion="36"/>
            <application android:debuggable="true"/>
        </manifest>"""
        with self.assertRaises(ValueError):
            gate.verify_manifest_metadata(base, "customer", "99", "1.2.3")
        release = base.replace('android:debuggable="true"', 'android:debuggable="false"')
        with self.assertRaises(ValueError):
            gate.verify_manifest_metadata(release, "merchant", "99", "1.2.3")
        with self.assertRaises(ValueError):
            gate.verify_manifest_metadata(release, "customer", "98", "1.2.3")


if __name__ == "__main__":
    unittest.main()
