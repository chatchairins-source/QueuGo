from pathlib import Path
import unittest

WORKFLOW = Path(".github/workflows/build-native-rider-pilot.yml").read_text()
TESTING_BRANCH = "work/play-testing-merchant-managed-20261202"


class PlayTestingNativePilotGuardTests(unittest.TestCase):
    def test_production_native_pilot_is_excluded_for_testing_refs(self):
        native_pilot = WORKFLOW.split("  native-pilot:\\n", 1)[1].split(
            "\\n  rpc-catalog-regression:", 1
        )[0]
        native_header = native_pilot.split("\\n    steps:", 1)[0]
        expected_guard = (
            f"if: github.base_ref != '{TESTING_BRANCH}' "
            f"&& github.ref_name != '{TESTING_BRANCH}' "
            f"&& github.head_ref != '{TESTING_BRANCH}'"
        )
        self.assertIn(expected_guard, native_header)
        self.assertIn("Prepare native Firebase configs", native_pilot)
        self.assertIn("QG_FIREBASE_GOOGLE_SERVICES_JSON_B64", native_pilot)
        self.assertIn("Capture native launch, map and voice service lifecycle on Android", native_pilot)

    def test_isolation_contract_covers_the_testing_branch(self):
        isolation_job = WORKFLOW.split("  play-testing-isolation-contract:\\n", 1)[1].split(
            "\\n  native-pilot:", 1
        )[0]
        self.assertIn(f"github.base_ref == '{TESTING_BRANCH}'", isolation_job)
        self.assertIn(f"github.ref_name == '{TESTING_BRANCH}'", isolation_job)
        self.assertIn("test_play_testing_native_pilot_guard.py", isolation_job)


if __name__ == "__main__":
    unittest.main()
