from pathlib import Path

WORKFLOW = Path(".github/workflows/rider-android-authenticated-review.yml").read_text()
PLAY_PACK = WORKFLOW.split("  play-pack-runtime:", 1)[1]
SKIP_PRODUCTION = WORKFLOW.split("  skip-production-review:", 1)[1].split("\n  capture:", 1)[0]
CAPTURE = WORKFLOW.split("\n  capture:", 1)[1].split("\n  play-pack-runtime:", 1)[0]
PUSH = WORKFLOW.split("  push:", 1)[1].split("\n# Authenticated", 1)[0]

TESTING_PREFIXES = (
    "work/play-testing-",
    "fix/play-testing-",
    "fix/ci-play-testing-",
    "work-native-play-testing-",
)

for prefix in TESTING_PREFIXES:
    head = f"startsWith(github.event.pull_request.head.ref, '{prefix}')"
    base = f"startsWith(github.event.pull_request.base.ref, '{prefix}')"
    ref = f"startsWith(github.ref_name, '{prefix}')"
    assert head in SKIP_PRODUCTION, f"Production skip missing for PR head prefix {prefix}"
    assert base in SKIP_PRODUCTION, f"Production skip missing for PR base prefix {prefix}"
    assert ref in SKIP_PRODUCTION, f"Production skip missing for dispatch ref prefix {prefix}"
    assert head in CAPTURE and base in CAPTURE and ref in CAPTURE, f"Capture defense-in-depth missing for {prefix}"
    assert " == false" in CAPTURE and "&& !(" not in CAPTURE, "Capture exclusion must remain YAML-safe without negation tags"
    assert f"      - '{prefix}**'" in PUSH, f"Authenticated review push trigger missing for {prefix}"

assert "QG_DEBUG_BACKEND_URL: https://ddauuodnxnclabevwmgu.supabase.co" in PLAY_PACK
assert "QG_MAP_SERVICE_BASE_URL: https://queuego-map-testing.onrender.com" in PLAY_PACK

# A Debug AAB pack on a Testing branch must have an exact-source Rider offline APK.
OFFLINE_WORKFLOW = Path(".github/workflows/rider-offline-routing.yml").read_text()
OFFLINE_PUSH = OFFLINE_WORKFLOW.split("  push:", 1)[1].split("\npermissions:", 1)[0]
for prefix in TESTING_PREFIXES:
    assert f"      - '{prefix}**'" in OFFLINE_PUSH, f"Rider Offline push trigger missing for {prefix}"
assert "      - work/play-testing-merchant-managed-20261202" in OFFLINE_PUSH
assert "      - '.github/workflows/rider-offline-routing.yml'" in OFFLINE_PUSH
assert "      - '.github/workflows/rider-android-authenticated-review.yml'" in OFFLINE_PUSH
assert "      - 'native-android/shared/**'" in OFFLINE_PUSH
assert "      - 'native-android/qa/test_play_testing_capture_guard.py'" in OFFLINE_PUSH
print("QUEUEGO_PLAY_TESTING_PRODUCTION_CAPTURE_PREFIX_GUARD_PASS")
