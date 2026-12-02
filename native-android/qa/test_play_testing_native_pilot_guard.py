from pathlib import Path

WORKFLOW = Path(".github/workflows/build-native-rider-pilot.yml").read_text()
TESTING_PREFIXES = (
    "work/play-testing-",
    "fix/play-testing-",
    "fix/ci-play-testing-",
    "work-native-play-testing-",
)

TRIGGERS = WORKFLOW.split("\npermissions:", 1)[0]
NATIVE_PILOT = WORKFLOW.split("  native-pilot:\n", 1)[1].split("\n  rpc-catalog-regression:", 1)[0]
NATIVE_HEADER = NATIVE_PILOT.split("\n    permissions:", 1)[0]
ISOLATION_JOB = WORKFLOW.split("  play-testing-isolation-contract:\n", 1)[1].split(
    "\n  native-pilot:", 1
)[0]

for prefix in TESTING_PREFIXES:
    glob = f"      - '{prefix}**'"
    assert glob in TRIGGERS, f"Native pilot workflow trigger missing for {prefix}"
    for context in ("github.base_ref", "github.ref_name", "github.head_ref"):
        expression = f"startsWith({context}, '{prefix}')"
        assert expression in NATIVE_HEADER, f"Production native-pilot guard missing {context} {prefix}"
        assert expression in ISOLATION_JOB, f"Testing isolation contract missing {context} {prefix}"

assert "Prepare native Firebase configs" in NATIVE_PILOT
assert "QG_FIREBASE_GOOGLE_SERVICES_JSON_B64" in NATIVE_PILOT
assert "Capture native launch, map and voice service lifecycle on Android" in NATIVE_PILOT

assert "      - '.github/workflows/build-native-rider-pilot.yml'" in TRIGGERS
print("QUEUEGO_PLAY_TESTING_NATIVE_PILOT_PREFIX_ISOLATION_PASS")
