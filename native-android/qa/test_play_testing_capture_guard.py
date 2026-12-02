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
print("QUEUEGO_PLAY_TESTING_PRODUCTION_CAPTURE_GUARD_PASS")
