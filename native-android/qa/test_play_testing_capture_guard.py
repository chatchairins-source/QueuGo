from pathlib import Path

WORKFLOW = Path(".github/workflows/rider-android-authenticated-review.yml").read_text()
PLAY_PACK = WORKFLOW.split("  play-pack-runtime:", 1)[1]
SKIP_PRODUCTION = WORKFLOW.split("  skip-production-review:", 1)[1].split("\n  capture:", 1)[0]
CAPTURE = WORKFLOW.split("\n  capture:", 1)[1].split("\n  play-pack-runtime:", 1)[0]

TESTING_BRANCHES = (
    "work/play-testing-merchant-managed-20261202",
    "fix/play-testing-no-production-auth-capture-guard-20261202",
)

for branch in TESTING_BRANCHES:
    assert f"github.event.pull_request.head.ref == '{branch}'" in SKIP_PRODUCTION
    assert f"github.ref_name == '{branch}'" in SKIP_PRODUCTION
    assert f"github.event.pull_request.head.ref != '{branch}'" in CAPTURE
    assert f"github.ref_name != '{branch}'" in CAPTURE

assert "QG_DEBUG_BACKEND_URL: https://ddauuodnxnclabevwmgu.supabase.co" in PLAY_PACK
assert "QG_MAP_SERVICE_BASE_URL: https://queuego-map-testing.onrender.com" in PLAY_PACK

# The exact-source Rider APK must be rebuilt whenever the Play QA guard or
# shared backend contract changes; otherwise the AAB pack can wait forever
# for an offline-tested APK from a different HEAD.
OFFLINE_WORKFLOW = Path(".github/workflows/rider-offline-routing.yml").read_text()
OFFLINE_PUSH = OFFLINE_WORKFLOW.split("  push:", 1)[1].split("\\npermissions:", 1)[0]
assert "      - work/play-testing-merchant-managed-20261202" in OFFLINE_PUSH
assert "      - '.github/workflows/rider-offline-routing.yml'" in OFFLINE_PUSH
assert "      - '.github/workflows/rider-android-authenticated-review.yml'" in OFFLINE_PUSH
assert "      - 'native-android/shared/**'" in OFFLINE_PUSH
assert "      - 'native-android/qa/test_play_testing_capture_guard.py'" in OFFLINE_PUSH
print("QUEUEGO_PLAY_TESTING_PRODUCTION_CAPTURE_GUARD_PASS")

