from pathlib import Path
import unittest

WORKFLOW = Path(".github/workflows/build-native-rider-pilot.yml").read_text()
AUTH_WORKFLOW = Path(".github/workflows/rider-android-authenticated-review.yml").read_text()
QA_BRANCHES = [
    "fix/play-testing-shared-backend-qa-triggers-20261203",
    "fix/play-testing-qa-ci-retry-20261203",
    "fix/play-testing-qa-ci-retry-ready-20261203",
    "fix/play-testing-qa-safe-auth-guard-20261203",
]
TESTING_BRANCH = "work/play-testing-merchant-managed-20261202"


class PlayTestingNativePilotGuardTests(unittest.TestCase):
    def test_production_native_pilot_is_excluded_for_testing_refs(self):
        native_pilot = WORKFLOW.split("  native-pilot:\n", 1)[1].split(
            "\n  rpc-catalog-regression:", 1
        )[0]
        native_header = native_pilot.split("\n    steps:", 1)[0]
        expected_guard = (
            f"if: github.base_ref != '{TESTING_BRANCH}' "
            f"&& github.ref_name != '{TESTING_BRANCH}' "
            f"&& github.head_ref != '{TESTING_BRANCH}'"
        )
        self.assertIn(expected_guard, native_header)
        self.assertIn("Prepare native Firebase configs", native_pilot)
        self.assertIn("QG_FIREBASE_GOOGLE_SERVICES_JSON_B64", native_pilot)
        self.assertIn("Capture native launch, map and voice service lifecycle on Android", native_pilot)

    def test_play_testing_qa_branches_never_run_production_authenticated_capture(self):
        skip_header = AUTH_WORKFLOW.split("  skip-production-review:\\n", 1)[1].split(
            "\\n    runs-on:", 1
        )[0]
        capture_header = AUTH_WORKFLOW.split("  capture:\\n", 1)[1].split(
            "\\n    runs-on:", 1
        )[0]
        for branch in QA_BRANCHES:
            self.assertIn(f"github.event.pull_request.head.ref == '{branch}'", skip_header)
            self.assertIn(f"github.event.pull_request.head.ref != '{branch}'", capture_header)
            self.assertIn(f"github.ref_name != '{branch}'", capture_header)

    def test_isolation_contract_covers_the_testing_branch(self):
        isolation_job = WORKFLOW.split("  play-testing-isolation-contract:\n", 1)[1].split(
            "\n  native-pilot:", 1
        )[0]
        self.assertIn(f"github.base_ref == '{TESTING_BRANCH}'", isolation_job)
        self.assertIn(f"github.ref_name == '{TESTING_BRANCH}'", isolation_job)
        self.assertIn("test_play_testing_native_pilot_guard.py", isolation_job)


if __name__ == "__main__":
    unittest.main()
