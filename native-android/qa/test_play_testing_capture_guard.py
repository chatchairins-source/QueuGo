from pathlib import Path

WORKFLOW = Path(".github/workflows/rider-android-authenticated-review.yml").read_text()


def section(name, next_name):
    return WORKFLOW.split(f"  {name}:\n", 1)[1].split(f"\n  {next_name}:", 1)[0]


SKIP_PRODUCTION = section("skip-production-review", "cancel-unsafe-capture")
CANCEL_UNSAFE = section("cancel-unsafe-capture", "capture")
CAPTURE = section("capture", "play-pack-runtime")
PLAY_PACK = WORKFLOW.split("  play-pack-runtime:\n", 1)[1]

TESTING_BRANCHES = (
    "work/play-testing-merchant-managed-20261202",
    "fix/play-testing-no-production-auth-capture-guard-20261202",
)
TESTING_PREFIXES = (
    "work/play-testing-",
    "fix/play-testing-",
    "fix/ci-play-testing-",
    "work-native-play-testing-",
)

for branch in TESTING_BRANCHES:
    assert f'"{branch}"' in SKIP_PRODUCTION
    assert f'"{branch}"' in CANCEL_UNSAFE

for prefix in TESTING_PREFIXES:
    head = f"startsWith(github.event.pull_request.head.ref, '{prefix}')"
    base = f"startsWith(github.event.pull_request.base.ref, '{prefix}')"
    ref = f"startsWith(github.ref_name, '{prefix}')"
    for block in (SKIP_PRODUCTION, CANCEL_UNSAFE, CAPTURE):
        assert head in block
        assert base in block
        assert ref in block

assert "vars.QG_ALLOW_PRODUCTION_AUTH_REVIEW == 'true'" in CAPTURE
assert "needs.credential-check.outputs.ready == 'true'" in CAPTURE
assert "needs.skip-production-review.result == 'skipped'" in CAPTURE
assert "needs.cancel-unsafe-capture.result == 'skipped'" in CAPTURE
assert "QG_REVIEW_SOURCE_REF" in CAPTURE
assert "QG_REVIEW_BASE_REF" in CAPTURE
assert "QG_DEBUG_BACKEND_URL: https://ddauuodnxnclabevwmgu.supabase.co" in PLAY_PACK
assert "QG_MAP_SERVICE_BASE_URL: https://queuego-map-testing.onrender.com" in PLAY_PACK
assert "queuego-debug-test-aabs-not-for-play-upload-" in PLAY_PACK

# Rebuild the exact-source Rider APK whenever the Play QA guard or shared
# backend contract changes; otherwise the AAB pack can reuse no stale APK.
OFFLINE_WORKFLOW = Path(".github/workflows/rider-offline-routing.yml").read_text()
OFFLINE_PUSH = OFFLINE_WORKFLOW.split("  push:", 1)[1].split("\\npermissions:", 1)[0]
assert "      - work/play-testing-merchant-managed-20261202" in OFFLINE_PUSH
assert "      - '.github/workflows/rider-offline-routing.yml'" in OFFLINE_PUSH
assert "      - '.github/workflows/rider-android-authenticated-review.yml'" in OFFLINE_PUSH
assert "      - 'native-android/shared/**'" in OFFLINE_PUSH
assert "      - 'native-android/qa/test_play_testing_capture_guard.py'" in OFFLINE_PUSH
print("QUEUEGO_PLAY_TESTING_PRODUCTION_CAPTURE_GUARD_PASS")
