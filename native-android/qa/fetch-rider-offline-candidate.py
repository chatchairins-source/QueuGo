"""Fetch only the successful exact-source offline candidate for authenticated QA."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
import zipfile
from gh_api_retry import github_api as gh

def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
repo = os.environ["GITHUB_REPOSITORY"]
root = Path(os.environ["RUNNER_TEMP"]) / "exact-rider-candidate"
root.mkdir(exist_ok=True)
deadline = time.monotonic() + 1800
while True:
    event = os.environ.get("GITHUB_EVENT_NAME", "").strip()
    assert event in ("push", "pull_request"), "Unsupported event for exact-source offline candidate"
    runs = json.loads(gh(f"repos/{repo}/actions/runs?head_sha={head}&event={event}&per_page=100"))["workflow_runs"]
    matching = [r for r in runs if r["name"] == "Rider in-process Thailand routing" and r["head_sha"] == head]
    required_run = os.environ.get("QG_REQUIRED_OFFLINE_RUN_ID", "").strip()
    assert not required_run or (required_run.isascii() and required_run.isdecimal() and int(required_run) > 0), "Invalid certification-linked Rider routing run id"
    successful = [r for r in matching if r["conclusion"] == "success"
                  and (not required_run or str(r["id"]) == required_run)]
    if successful:
        run = max(successful, key=lambda r: r["id"])
        break
    # Do not fail on an older failed run while the exact-source run is still queued.
    # Wait for a successful exact-HEAD candidate until the bounded deadline; never
    # accept a failed/cancelled run or an artifact from a different source SHA.
    assert time.monotonic() < deadline, "No successful exact-source offline candidate"
    time.sleep(15)
items = json.loads(gh(f"repos/{repo}/actions/runs/{run['id']}/artifacts?per_page=100"))["artifacts"]
def download_part(i):
    name = f"rider-unreleased-country-part0{i}-{head}"
    choices = [a for a in items if a["name"] == name and not a["expired"]]
    assert len(choices) == 1, "Missing unique candidate part: " + name
    a = choices[0]
    archive = root / f"part{i}.zip"
    gh(f"repos/{repo}/actions/artifacts/{a['id']}/zip", output_file=archive)
    assert sha(archive) == a["digest"].removeprefix("sha256:"), "Artifact digest mismatch"
    part_name = f"rider-debug.apk.part0{i}"
    expected = {part_name}
    if i == 0:
        expected.update({"build-commit.txt", "parts.sha256", "whole-apk.sha256",
                         "rider-debug-androidTest.apk", "instrumentation-apk.sha256"})
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        assert len(names) == len(expected) and set(names) == expected, "Unexpected artifact members"
        z.extractall(root)
    archive.unlink()


download_part(0)
parts = []
for index, line in enumerate((root / "parts.sha256").read_text().splitlines()):
    digest, name = line.split()
    assert index < 3 and name == f"rider-debug.apk.part0{index}", "Non-contiguous APK parts"
    assert re.fullmatch(r"[0-9a-f]{64}", digest), "Invalid part checksum"
    parts.append((digest, name))
assert parts, "Missing APK parts"
for index in range(1, len(parts)):
    download_part(index)
assert (root / "build-commit.txt").read_text().strip() == head
# Preserve the instrumentation APK built by the exact offline-tested source.
instrument = root / "rider-debug-androidTest.apk"
instrument_manifest = root / "instrumentation-apk.sha256"
assert instrument.is_file() and instrument_manifest.is_file(), "Missing matching instrumentation APK"
instrument_lines = instrument_manifest.read_text().splitlines()
assert len(instrument_lines) == 1, "Invalid instrumentation manifest"
instrument_digest, instrument_name = instrument_lines[0].split()
assert instrument_name == instrument.name and re.fullmatch(r"[0-9a-f]{64}", instrument_digest), "Unsafe instrumentation checksum"
assert sha(instrument) == instrument_digest, "Instrumentation APK checksum mismatch"
for digest, name in parts:
    assert sha(root / name) == digest, "Part digest mismatch"
target = Path("native-android/rider/build/outputs/apk/debug/rider-debug.apk")
target.parent.mkdir(parents=True, exist_ok=True)
with target.open("wb") as out:
    for _, name in parts:
        with (root / name).open("rb") as stream:
            while chunk := stream.read(1024 * 1024):
                out.write(chunk)
assert sha(target) == (root / "whole-apk.sha256").read_text().split()[0], "Whole APK mismatch"
test_target = Path("native-android/rider/build/outputs/apk/androidTest/debug/rider-debug-androidTest.apk")
test_target.parent.mkdir(parents=True, exist_ok=True)
import shutil
shutil.copyfile(instrument, test_target)
assert sha(test_target) == instrument_digest, "Copied instrumentation APK mismatch"
Path("artifacts/rider-authenticated-review").mkdir(parents=True, exist_ok=True)
Path("artifacts/rider-authenticated-review/candidate.json").write_text(json.dumps({
    "source_head": head, "offline_run_id": run["id"], "apk_sha256": sha(target),
    "same_offline_tested_apk": True, "instrumentation_apk_sha256": instrument_digest,
    "same_offline_tested_instrumentation_apk": True, "physical_road_test": False
}, indent=2) + "\n")
print("QUEUEGO_EXACT_OFFLINE_CANDIDATE_VERIFIED", head, sha(target))
