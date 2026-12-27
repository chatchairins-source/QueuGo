"""Reuse verified offline DATA only; retain its original run and source identity."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[2]
RUN = 52074362890
SOURCE = "5e751335517b5862742d76f23455c9cc5a9b243f"


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", path], text=True))


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


repo = os.environ["GITHUB_REPOSITORY"]
run = api(f"repos/{repo}/actions/runs/{RUN}")
if run.get("head_sha") != SOURCE or run.get("conclusion") != "success" or run.get("path") != ".github/workflows/rider-offline-routing.yml":
    raise ValueError("Pinned offline data producer is not successful")
# Data is reusable across code-only changes, but never after its inputs change.
diff = api(f"repos/{repo}/compare/{SOURCE}...{os.environ['GITHUB_SHA']}")
if len(diff.get("files", [])) >= 300:
    raise ValueError("Offline source comparison is truncated")
for item in diff.get("files", []):
    path = item["filename"]
    if path.startswith("ops/maps/") or path == "native-android/qa/stage-play-rider-assets.py":
        raise ValueError("Offline asset inputs changed; rebuild their producer")
items = api(f"repos/{repo}/actions/runs/{RUN}/artifacts?per_page=100")["artifacts"]
work = Path(os.environ["RUNNER_TEMP"]) / "reused-country-data"
work.mkdir()
for index in range(3):
    name = f"rider-unreleased-country-part0{index}-{SOURCE}"
    matches = [a for a in items if a["name"] == name and not a["expired"]]
    if len(matches) != 1:
        raise ValueError("Pinned offline asset artifact is unavailable")
    artifact = matches[0]
    archive = work / f"part{index}.zip"
    with archive.open("wb") as output:
        subprocess.run(["gh", "api", f"repos/{repo}/actions/artifacts/{artifact['id']}/zip"], stdout=output, check=True)
    if sha(archive) != artifact["digest"].removeprefix("sha256:"):
        raise ValueError("Offline artifact checksum mismatch")
    allowed = {f"rider-debug.apk.part0{index}"}
    if index == 0:
        allowed.update({"build-commit.txt", "parts.sha256", "whole-apk.sha256", "rider-debug-androidTest.apk", "instrumentation-apk.sha256"})
    with zipfile.ZipFile(archive) as z:
        if len(z.namelist()) != len(allowed) or set(z.namelist()) != allowed:
            raise ValueError("Unexpected offline artifact members")
        z.extractall(work)
    archive.unlink()
if (work / "build-commit.txt").read_text().strip() != SOURCE:
    raise ValueError("Offline producer source mismatch")
lines = (work / "parts.sha256").read_text().splitlines()
if len(lines) != 3:
    raise ValueError("Missing offline APK part manifest")
apk = work / "offline-data-source.apk"
with apk.open("wb") as output:
    for index, line in enumerate(lines):
        digest, name = line.split()
        if name != f"rider-debug.apk.part0{index}" or sha(work / name) != digest:
            raise ValueError("Offline APK part mismatch")
        with (work / name).open("rb") as part:
            for chunk in iter(lambda: part.read(1024 * 1024), b""):
                output.write(chunk)
if sha(apk) != (work / "whole-apk.sha256").read_text().split()[0]:
    raise ValueError("Offline data source APK checksum mismatch")
spec = importlib.util.spec_from_file_location("country_assets", ROOT / "native-android/qa/stage-play-rider-assets.py")
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)
with zipfile.ZipFile(apk) as z:
    if len(z.namelist()) != len(set(z.namelist())):
        raise ValueError("Duplicate APK entries")
    for member, target in stage.FILES.items():
        info = z.getinfo(member)
        if not 0 < info.file_size <= stage.MAX_PACK_BYTES:
            raise ValueError("Invalid offline data length")
        target.parent.mkdir(parents=True, exist_ok=True)
        with z.open(member) as data, target.open("wb") as output:
            for chunk in iter(lambda: data.read(1024 * 1024), b""):
                output.write(chunk)
checks = stage.check_file_metadata()
receipt = {"producer_run": RUN, "producer_source": SOURCE, "artifact_only": True,
           "data_checks": checks, "current_build_device_acceptance": False}
(Path(os.environ["RUNNER_TEMP"]) / "offline-data-provenance.json").write_text(json.dumps(receipt, indent=2))
print("Verified reusable nationwide data; no old application code or test acceptance substituted")
