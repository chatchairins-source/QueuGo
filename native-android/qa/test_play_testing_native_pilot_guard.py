from pathlib import Path

WORKFLOW = Path(".github/workflows/build-native-rider-pilot.yml").read_text()
TESTING_BRANCH = "work/play-testing-merchant-managed-20261202"

NATIVE_PILOT = WORKFLOW.split("  native-pilot:\n", 1)[1].split("\n  rpc-catalog-regression:", 1)[0]
NATIVE_HEADER = NATIVE_PILOT.split("\n    steps:", 1)[0]
EXPECTED_NATIVE_GUARD = (
    f"if: github.base_ref != '{TESTING_BRANCH}' "
    f"&& github.ref_name != '{TESTING_BRANCH}' "
    f"&& github.head_ref != '{TESTING_BRANCH}'"
)
assert EXPECTED_NATIVE_GUARD in NATIVE_HEADER, (
    "Production-configured native-pilot must be skipped for Play Testing PR, push and manual-dispatch refs"
)
assert "Prepare native Firebase configs" in NATIVE_PILOT
assert "QG_FIREBASE_GOOGLE_SERVICES_JSON_B64" in NATIVE_PILOT
assert "Capture native launch, map and voice service lifecycle on Android" in NATIVE_PILOT

ISOLATION_JOB = WORKFLOW.split("  play-testing-isolation-contract:\n", 1)[1].split(
    "\n  native-pilot:", 1
)[0]
assert f"github.base_ref == '{TESTING_BRANCH}'" in ISOLATION_JOB
assert f"github.ref_name == '{TESTING_BRANCH}'" in ISOLATION_JOB
assert "test_play_testing_native_pilot_guard.py" in ISOLATION_JOB

print("QUEUEGO_PLAY_TESTING_NATIVE_PILOT_ISOLATION_PASS")
