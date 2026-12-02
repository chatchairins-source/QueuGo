from pathlib import Path
import unittest

WORKFLOW = Path(".github/workflows/build-native-rider-pilot.yml").read_text()
AUTH_WORKFLOW = Path(".github/workflows/rider-android-authenticated-review.yml").read_text()
QA_BRANCHES = [
    "work/native-customer-store-delivery-quote-20261201",
    "work/native-merchant-customer-checkout-integration-20261201",
    "work/play-testing-merchant-managed-20261202",
    "fix/play-testing-firebase-project-pin-20261202",
    "fix/merchant-rider-exclusive-rls-rebased-20261202",
    "fix/native-shop-rider-invite-country-code-landline-20261202",
    "fix/native-shop-rider-invite-country-code-landline-v2-20261202",
    "fix/qa-auth-review-shop-delivery-capture-20261202",
    "fix/qa-suppress-login-failure-screenshots-20261202",
    "fix/native-debug-backend-fail-closed-20261202",
    "fix/native-debug-backend-fail-closed-integration-20261202",
    "fix/play-testing-no-production-auth-capture-guard-20261202",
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
        self.assertIn(f"github.base_ref != '{TESTING_BRANCH}'", native_header)
        self.assertIn(f"github.ref_name != '{TESTING_BRANCH}'", native_header)
        self.assertIn(f"github.head_ref != '{TESTING_BRANCH}'", native_header)
        self.assertIn("Prepare native Firebase configs", native_pilot)
        self.assertIn("QG_FIREBASE_GOOGLE_SERVICES_JSON_B64", native_pilot)
        self.assertIn("Capture native launch, map and voice service lifecycle on Android", native_pilot)

    def test_play_testing_qa_branches_never_run_production_authenticated_capture(self):
        skip_header = AUTH_WORKFLOW.split("  skip-production-review:\n", 1)[1].split(
            "\n    runs-on:", 1
        )[0]
        cancel_header = AUTH_WORKFLOW.split("  cancel-unsafe-capture:\n", 1)[1].split(
            "\n    runs-on:", 1
        )[0]
        capture_header = AUTH_WORKFLOW.split("  capture:\n", 1)[1].split(
            "\n    runs-on:", 1
        )[0]
        cancel_concurrency = cancel_header.split("\n    runs-on:", 1)[0]
        capture_concurrency = capture_header.split("\n    runs-on:", 1)[0]
        self.assertIn("group: queuego-authenticated-review-accounts", cancel_concurrency)
        self.assertIn("cancel-in-progress: true", cancel_concurrency)
        self.assertIn("group: queuego-authenticated-review-accounts", capture_concurrency)
        self.assertIn("cancel-in-progress: false", capture_concurrency)
        self.assertIn("vars.QG_ALLOW_PRODUCTION_AUTH_REVIEW == 'true'", capture_header)
        self.assertIn("needs.credential-check.outputs.ready == 'true'", capture_header)
        self.assertIn("needs.skip-production-review.result == 'skipped'", capture_header)
        self.assertIn("needs.cancel-unsafe-capture.result == 'skipped'", capture_header)
        self.assertIn("Reject Production authenticated capture on isolated Native/Play Testing/security refs", AUTH_WORKFLOW)
        for branch in QA_BRANCHES:
            self.assertIn(f'"{branch}"', skip_header)
            self.assertIn(f'"{branch}"', cancel_header)
            self.assertIn(f"github.event.pull_request.head.ref != '{branch}'", capture_header)
            self.assertIn(f"github.ref_name != '{branch}'", capture_header)

    def test_isolation_contract_covers_the_testing_branch(self):
        isolation_job = WORKFLOW.split("  play-testing-isolation-contract:\n", 1)[1].split(
            "\n  native-pilot:", 1
        )[0]
        self.assertIn(f"github.base_ref == '{TESTING_BRANCH}'", isolation_job)
        self.assertIn(f"github.ref_name == '{TESTING_BRANCH}'", isolation_job)
        self.assertIn("test_play_testing_native_pilot_guard.py", isolation_job)


    def test_testing_prefixes_are_denied_and_keep_exact_source_triggers(self):
        prefixes = (
            "work/play-testing-",
            "fix/play-testing-",
            "fix/ci-play-testing-",
            "work-native-play-testing-",
        )
        skip_header = AUTH_WORKFLOW.split("  skip-production-review:\\n", 1)[1].split(
            "\\n    runs-on:", 1
        )[0]
        cancel_header = AUTH_WORKFLOW.split("  cancel-unsafe-capture:\\n", 1)[1].split(
            "\\n    runs-on:", 1
        )[0]
        capture_header = AUTH_WORKFLOW.split("  capture:\\n", 1)[1].split(
            "\\n    runs-on:", 1
        )[0]
        runtime_guard = AUTH_WORKFLOW.split(
            "Reject Production authenticated capture on isolated Native/Play Testing/security refs", 1
        )[1].split("\\n      - uses:", 1)[0]
        native_pilot = WORKFLOW.split("  native-pilot:\\n", 1)[1].split(
            "\\n  rpc-catalog-regression:", 1
        )[0]
        native_header = native_pilot.split("\\n    permissions:", 1)[0]
        isolation_job = WORKFLOW.split("  play-testing-isolation-contract:\\n", 1)[1].split(
            "\\n  native-pilot:", 1
        )[0]
        for prefix in prefixes:
            head = f"startsWith(github.event.pull_request.head.ref, '{prefix}')"
            base = f"startsWith(github.event.pull_request.base.ref, '{prefix}')"
            ref = f"startsWith(github.ref_name, '{prefix}')"
            self.assertIn(head, skip_header)
            self.assertIn(base, skip_header)
            self.assertIn(ref, skip_header)
            self.assertIn(head, cancel_header)
            self.assertIn(base, cancel_header)
            self.assertIn(ref, cancel_header)
            self.assertIn(head, capture_header)
            self.assertIn(base, capture_header)
            self.assertIn(ref, capture_header)
            self.assertIn(f"{prefix}*:*", runtime_guard)
            self.assertIn(f"*:{prefix}*", runtime_guard)
            self.assertIn("QG_REVIEW_SOURCE_REF", runtime_guard)
            self.assertIn("QG_REVIEW_BASE_REF", runtime_guard)
            self.assertIn(f"startsWith(github.base_ref, '{prefix}')", native_header)
            self.assertIn(f"startsWith(github.ref_name, '{prefix}')", native_header)
            self.assertIn(f"startsWith(github.head_ref, '{prefix}')", native_header)
            self.assertIn(f"startsWith(github.base_ref, '{prefix}')", isolation_job)
            self.assertIn(f"startsWith(github.ref_name, '{prefix}')", isolation_job)
            self.assertIn(f"startsWith(github.head_ref, '{prefix}')", isolation_job)

        for path in (
            ".github/workflows/rider-offline-routing.yml",
            ".github/workflows/native-backend-environment.yml",
            ".github/workflows/rc-tests.yml",
            ".github/workflows/rider-android-authenticated-review.yml",
            ".github/workflows/build-native-rider-pilot.yml",
            ".github/workflows/native-customer-p0.yml",
        ):
            workflow = Path(path).read_text()
            for prefix in prefixes:
                self.assertIn(f"'{prefix}**'", workflow, f"{path} missing {prefix} trigger")


if __name__ == "__main__":
    unittest.main()
