"""Private evidence intake unit fixtures; never valid release proof."""
import importlib.util
import json
from pathlib import Path
import unittest
import zipfile

HERE = Path(__file__).resolve().parent
script = HERE / "certify-play-testing-evidence.py"
if not script.is_file():
    script = HERE.parent / "native-android/qa/certify-play-testing-evidence.py"
spec = importlib.util.spec_from_file_location("certifier", script)
cert = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cert)
base_spec = importlib.util.spec_from_file_location("gate_fixture", HERE / "test-native-play-testing-gate.py")
base = importlib.util.module_from_spec(base_spec)
base_spec.loader.exec_module(base)


class IntakeTests(unittest.TestCase):
    def setUp(self):
        self.fixture = base.TestingGateTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.root = self.fixture.base
        self.manifest = self.fixture.manifest
        self.manifest["reviewed_by_operator"] = True
        self.manifest.pop("certification_run_id", None)
        self.files = {}
        for check in cert.gate.REQUIRED_CHECKS:
            name = check + ".json"
            report = json.loads((self.fixture.evidence / name).read_text())
            path = f"proofs/{check}/fixture.log"
            data = b"UNIT TEST FIXTURE ONLY -- NOT RELEASE EVIDENCE"
            self.files[path] = data
            report["raw_evidence"] = [{"file": path, "bytes": len(data), "sha256": cert.gate.sha(data)}]
            raw = json.dumps(report).encode()
            self.files[name] = raw
            self.manifest["reports"][check]["sha256"] = cert.gate.sha(raw)

    def build(self):
        path = self.root / "fixture.zip"
        self.files["testing-release-evidence.json"] = json.dumps(self.manifest).encode()
        with zipfile.ZipFile(path, "w") as z:
            for name, data in self.files.items():
                z.writestr(name, data)
        return path

    def intake(self):
        path = self.build()
        cert.read_bundle(path, self.root / "out", self.fixture.source, self.fixture.run_id,
                         self.fixture.env, self.fixture.firebase, cert.gate.sha(path.read_bytes()),
                         {k: "123" for k in cert.CI_PATHS})

    def test_sanitized_output(self):
        self.intake()
        result = json.loads((self.root / "out/testing-release-evidence.json").read_text())
        self.assertEqual(result["certification_run_id"], self.fixture.run_id)
        self.assertEqual(set(result["ci_run_ids"]), set(cert.CI_PATHS))
        self.assertFalse(result["production_certified"])
        self.assertFalse((self.root / "out/proofs").exists())

    def test_raw_proof_missing_refused(self):
        del self.files["proofs/storage/fixture.log"]
        with self.assertRaises(ValueError):
            self.intake()

    def test_raw_proof_modified_refused(self):
        self.files["proofs/storage/fixture.log"] = b"changed"
        with self.assertRaises(ValueError):
            self.intake()

    def test_unsafe_file_refused(self):
        self.files["../unsafe.log"] = b"not allowed"
        with self.assertRaises(ValueError):
            self.intake()

    def test_review_required(self):
        self.manifest["reviewed_by_operator"] = False
        with self.assertRaises(ValueError):
            self.intake()

    def test_real_ci_provenance_guard(self):
        run = {"id": 123, "head_sha": self.fixture.source, "head_branch": "main",
               "path": cert.CI_PATHS["rc"], "event": "push", "status": "completed", "conclusion": "success"}
        cert.check_ci_run(run, self.fixture.source, "123", cert.CI_PATHS["rc"])
        run["head_sha"] = "b" * 40
        with self.assertRaises(ValueError):
            cert.check_ci_run(run, self.fixture.source, "123", cert.CI_PATHS["rc"])


    def test_required_ci_jobs_must_all_complete_successfully(self):
        for kind, names in cert.CI_REQUIRED_JOBS.items():
            jobs = [{"name": name, "status": "completed", "conclusion": "success"} for name in names]
            cert.check_ci_jobs(jobs, kind, "main")
            jobs[0]["conclusion"] = "skipped"
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                cert.check_ci_jobs(jobs, kind, "main")

    def test_missing_required_ci_job_is_rejected(self):
        jobs = [{"name": "rpc-catalog-regression", "status": "completed", "conclusion": "success"}]
        with self.assertRaises(ValueError):
            cert.check_ci_jobs(jobs, "native", "main")

    def test_isolated_native_requires_isolation_and_skipped_production_pilot(self):
        branch = "work/play-testing-merchant-managed-20261202"
        names = (cert.CI_REQUIRED_JOBS["native"] - {"native-pilot"}) | {"play-testing-isolation-contract"}
        jobs = [{"name": name, "status": "completed", "conclusion": "success"} for name in names]
        jobs.append({"name": "native-pilot", "status": "completed", "conclusion": "skipped"})
        cert.check_ci_jobs(jobs, "native", branch)
        for missing in ("play-testing-isolation-contract", "native-pilot", "rpc-catalog-regression",
                        "customer Kotlin/JVM + Debug APK", "merchant Kotlin/JVM + Debug APK",
                        "rider Kotlin/JVM + Debug APK"):
            with self.subTest(missing=missing), self.assertRaises(ValueError):
                cert.check_ci_jobs([job for job in jobs if job["name"] != missing], "native", branch)
        for conclusion in ("success", "failure", "cancelled"):
            with self.subTest(pilot=conclusion), self.assertRaises(ValueError):
                cert.check_ci_jobs([dict(job, conclusion=conclusion) if job["name"] == "native-pilot" else job
                                    for job in jobs], "native", branch)
        for conclusion in ("skipped", "failure", "cancelled"):
            with self.subTest(isolation=conclusion), self.assertRaises(ValueError):
                cert.check_ci_jobs([dict(job, conclusion=conclusion) if job["name"] == "play-testing-isolation-contract" else job
                                    for job in jobs], "native", branch)
        with self.assertRaises(ValueError):
            cert.check_ci_jobs(jobs, "native", "main")
        with self.assertRaises(ValueError):
            cert.check_ci_jobs(jobs, "native", "work/untrusted-testing-source")
        with self.assertRaises(ValueError):
            cert.check_ci_jobs(jobs + [jobs[-1]], "native", branch)

    def test_merchant_managed_testing_branch_is_trusted_for_ci(self):
        self.assertIn("work/play-testing-merchant-managed-20261202", cert.CI_BRANCHES)
        self.assertIn("work/play-testing-merchant-managed-20261202", cert.gate.BRANCHES)
        self.assertNotIn("work/untrusted-testing-source", cert.CI_BRANCHES)


    def test_firebase_project_pin_uses_public_repo_variable(self):
        root = HERE.parent
        workflows = (
            root / ".github/workflows/internal-app-sharing-aabs.yml",
            root / ".github/workflows/native-play-testing-certification.yml",
            root / ".github/workflows/native-play-testing-release.yml",
        )
        for workflow in workflows:
            source = workflow.read_text()
            with self.subTest(workflow=workflow.name):
                self.assertIn("${{ vars.QG_PLAY_TESTING_FIREBASE_PROJECT_ID || 'queuego-testing' }}", source)
                self.assertNotIn("${{ secrets.QG_PLAY_TESTING_FIREBASE_PROJECT_ID }}", source)


if __name__ == "__main__":
    unittest.main()
