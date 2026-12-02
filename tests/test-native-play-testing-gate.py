"""Verifier unit fixtures only; these are never release evidence."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

PATH = Path(__file__).resolve().parent / "verify-play-testing-release-gate.py"
if not PATH.is_file():
    PATH = Path(__file__).resolve().parents[1] / "native-android/qa/verify-play-testing-release-gate.py"
SPEC = importlib.util.spec_from_file_location("testing_gate", PATH)
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


class TestingGateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.evidence = self.base / "evidence"
        self.evidence.mkdir()
        self.firebase = self.base / "native-android"
        self.source = "a" * 40
        self.run_id = "123"
        self.env = {
            "QG_ENABLE_PLAY_TESTING_VARIANT": "1",
            "QG_PLAY_TESTING_BACKEND_URL": gate.BACKEND,
            "QG_PLAY_TESTING_BACKEND_PUBLISHABLE_KEY": "sb_publishable_test_fixture_only",
            "QG_MAP_SERVICE_BASE_URL": "https://queuego-map-testing.onrender.com",
            "QG_ANDROID_SIGNING_CERT_SHA256": "a" * 64,
            "QG_NATIVE_VERSION_NAME": "1.0.0",
            "QG_PLAY_TESTING_FIREBASE_PROJECT_ID": "synthetic-unit-test",
        }
        configs, apps, reports = {}, {}, {}
        for role in gate.ROLES:
            self.env[f"QG_{role.upper()}_VERSION_CODE"] = "10"
            apps[role] = {"application_id": f"com.queuego.{role}", "version_code": 10,
                          "observed_play_max_version_code": 9}
            directory = self.firebase / role
            directory.mkdir(parents=True)
            raw = json.dumps({"project_info": {"project_id": "synthetic-unit-test"},
                              "client": [{"client_info": {
                                  "android_client_info": {"package_name": f"com.queuego.{role}"},
                                  "mobilesdk_app_id": "fixture-only"}}]}).encode()
            (directory / "google-services.json").write_bytes(raw)
            configs[role] = gate.sha(raw)
        for check, flags in gate.REQUIRED_CHECKS.items():
            raw = json.dumps({"check": check, "result": "PASS", "source_sha": self.source,
                              "scope": gate.SCOPE, "testing_project_ref": gate.PROJECT,
                              "checks": {flag: True for flag in flags}}).encode()
            name = check + ".json"
            (self.evidence / name).write_bytes(raw)
            reports[check] = {"file": name, "sha256": gate.sha(raw)}
        self.manifest = {"schema_version": 1, "result": "PASS", "scope": gate.SCOPE,
                         "production_certified": False, "source_sha": self.source,
                         "certification_run_id": self.run_id, "testing_project_ref": gate.PROJECT,
                         "backend_url": gate.BACKEND,
                         "publishable_key_sha256": gate.sha(self.env["QG_PLAY_TESTING_BACKEND_PUBLISHABLE_KEY"].encode()),
                         "map_service_base_url": self.env["QG_MAP_SERVICE_BASE_URL"],
                         "signing_certificate_sha256": "a" * 64, "version_name": "1.0.0",
                         "apps": apps, "firebase": {"project_id": "synthetic-unit-test", "config_sha256": configs},
                         "reports": reports}

    def validate(self):
        (self.evidence / "testing-release-evidence.json").write_text(json.dumps(self.manifest))
        gate.validate_evidence(self.evidence, self.source, self.run_id, self.env, self.firebase)

    def test_complete_fixture(self):
        self.validate()

    def test_false_production_claim_rejected(self):
        self.manifest["production_certified"] = True
        with self.assertRaises(ValueError):
            self.validate()

    def test_wrong_source_rejected(self):
        self.manifest["source_sha"] = "b" * 40
        with self.assertRaises(ValueError):
            self.validate()

    def test_missing_report_rejected(self):
        del self.manifest["reports"]["storage"]
        with self.assertRaises(ValueError):
            self.validate()

    def test_modified_report_rejected(self):
        (self.evidence / "storage.json").write_text("{}")
        with self.assertRaises(ValueError):
            self.validate()

    def test_version_not_newer_rejected(self):
        self.manifest["apps"]["rider"]["observed_play_max_version_code"] = 10
        with self.assertRaises(ValueError):
            self.validate()

    def test_production_url_rejected(self):
        self.env["QG_PLAY_TESTING_BACKEND_URL"] = "https://pkypiqhlrmzocysgeqew.supabase.co"
        with self.assertRaises(ValueError):
            self.validate()

    def test_dedicated_testing_map_origin_and_api_path_allowed(self):
        gate.check_https_origin("https://queuego-map-testing.onrender.com")
        gate.check_https_origin("https://queuego-map-testing.onrender.com/map-api")

    def test_untrusted_public_map_origin_rejected(self):
        for origin in (
            "https://map-testing.example.invalid",
            "https://queuego-map-testing.onrender.com.attacker.invalid",
            "https://queuego-map-buriram.onrender.com",
        ):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                gate.check_https_origin(origin)

    def test_production_map_rejected(self):
        self.env["QG_MAP_SERVICE_BASE_URL"] = "https://queuego-map-buriram.onrender.com"
        with self.assertRaises(ValueError):
            self.validate()

    def test_missing_firebase_rejected(self):
        (self.firebase / "customer/google-services.json").unlink()
        with self.assertRaises(ValueError):
            self.validate()

    def test_missing_firebase_project_pin_rejected(self):
        self.env.pop("QG_PLAY_TESTING_FIREBASE_PROJECT_ID")
        with self.assertRaises(ValueError):
            self.validate()

    def test_mismatched_firebase_project_pin_rejected(self):
        self.env["QG_PLAY_TESTING_FIREBASE_PROJECT_ID"] = "not-the-testing-project"
        with self.assertRaises(ValueError):
            self.validate()

    def test_trusted_run(self):
        run = {"id": 123, "head_sha": self.source, "head_branch": "main",
               "path": gate.CERT_WORKFLOW, "event": "workflow_dispatch", "status": "completed",
               "conclusion": "success"}
        gate.validate_run(run, self.source, self.run_id)
        run["conclusion"] = "failure"
        with self.assertRaises(ValueError):
            gate.validate_run(run, self.source, self.run_id)


    def test_merchant_managed_testing_branch_is_explicitly_trusted(self):
        self.assertIn("work/play-testing-merchant-managed-20261202", gate.BRANCHES)
        self.assertNotIn("work/native-merchant-customer-checkout-integration-20261201", gate.BRANCHES)
        self.assertNotIn("work/untrusted-testing-source", gate.BRANCHES)


if __name__ == "__main__":
    unittest.main()
