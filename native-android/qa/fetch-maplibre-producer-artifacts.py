#!/usr/bin/env python3
"""Fetch only the pinned MapLibre producer artifacts for the reviewed builder commit.

GitHub artifact IDs are ephemeral. Selection is by workflow file, exact producer
commit, successful run, exact artifact name, non-expired status, then the
consumer's independent SHA-256/provenance/ELF checks.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess

REPO = os.environ.get("GITHUB_REPOSITORY", "")
BUILDER = "5859c94d69d3b67f26638b3a75847f63bc42a0d8"
WORKFLOW = "rider-maplibre-compat.yml"
ABIS = ("x86_64", "arm64-v8a")


def api(path):
    result = subprocess.run(
        ["gh", "api", "-H", "Accept: application/vnd.github+json", path],
        check=True, capture_output=True, text=True, timeout=60,
    )
    return json.loads(result.stdout)


def main():
    if not REPO or "/" not in REPO or not os.environ.get("GH_TOKEN"):
        raise SystemExit("GitHub repository/token context missing; refusing artifact fallback")
    workflow = api(f"repos/{REPO}/actions/workflows/{WORKFLOW}")
    runs = api(
        f"repos/{REPO}/actions/workflows/{workflow['id']}/runs"
        f"?head_sha={BUILDER}&status=success&per_page=100"
    ).get("workflow_runs", [])
    candidates = [
        run for run in runs
        if run.get("head_sha") == BUILDER
        and run.get("conclusion") == "success"
        and run.get("workflow_id") == workflow["id"]
    ]
    if not candidates:
        raise SystemExit("No successful pinned MapLibre producer run for the reviewed builder commit")
    candidates.sort(key=lambda run: run.get("run_number", 0), reverse=True)

    selected = None
    for run in candidates:
        artifacts = api(f"repos/{REPO}/actions/runs/{run['id']}/artifacts").get("artifacts", [])
        by_name = {item.get("name"): item for item in artifacts if not item.get("expired")}
        expected = {
            abi: f"maplibre-uniform4625-{abi}-{BUILDER}" for abi in ABIS
        }
        if all(name in by_name and by_name[name].get("size_in_bytes", 0) > 0
               for name in expected.values()):
            selected = (run, by_name, expected)
            break
    if selected is None:
        raise SystemExit("Successful producer runs exist, but the exact non-expired ABI artifacts are unavailable")

    run, artifacts, expected = selected
    output = Path(os.environ["RUNNER_TEMP"]) / "maplibre-compat-inputs"
    output.mkdir(parents=True, exist_ok=True)
    for abi in ABIS:
        artifact = artifacts[expected[abi]]
        target = output / f"{abi}.zip"
        if target.exists():
            target.unlink()
        with target.open("wb") as destination:
            subprocess.run(
                ["gh", "api", f"repos/{REPO}/actions/artifacts/{artifact['id']}/zip"],
                check=True, stdout=destination, timeout=180,
            )
        if not target.is_file() or target.stat().st_size == 0:
            raise SystemExit(f"Producer artifact download was empty: {abi}")
        expected_digest = artifact.get("digest")
        if expected_digest:
            actual_digest = "sha256:" + hashlib.sha256(target.read_bytes()).hexdigest()
            if actual_digest != expected_digest:
                raise SystemExit(f"GitHub artifact digest mismatch: {abi}")
        print(json.dumps({
            "producer_run_id": run["id"],
            "producer_head_sha": run["head_sha"],
            "artifact_name": artifact["name"],
            "artifact_id": artifact["id"],
            "artifact_bytes": target.stat().st_size,
            "artifact_digest_metadata": artifact.get("digest"),
            "abi": abi,
        }, sort_keys=True))
    print("MAPLIBRE_PRODUCER_ARTIFACTS_FETCHED; consumer SHA-256/provenance checks remain mandatory")


if __name__ == "__main__":
    main()
