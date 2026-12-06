"""Intake private, actual Testing evidence; never generate or certify Production proof."""
from __future__ import annotations
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import urllib.parse
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("testing_gate", HERE / "verify-play-testing-release-gate.py")
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)
MAX_ZIP_BYTES = 50 * 1024 * 1024
MAX_RAW_BYTES = 128 * 1024 * 1024
CI_PATHS = {
    "rc": ".github/workflows/rc-tests.yml",
    "native": ".github/workflows/build-native-rider-pilot.yml",
    "customer_runtime": ".github/workflows/native-customer-p0.yml",
    "rider_offline": ".github/workflows/rider-offline-routing.yml",
}
CI_BRANCHES = gate.BRANCHES | {"work-native-play-testing-ci-20261128"}
CI_REQUIRED_JOBS = {
    "rc": {"test"},
    "native": {
        "native-pilot",
        "rpc-catalog-regression",
        "customer Kotlin/JVM + Debug APK",
        "merchant Kotlin/JVM + Debug APK",
        "rider Kotlin/JVM + Debug APK",
    },
    "customer_runtime": {f"picker-runtime ({api})" for api in (26, 30, 33, 35)},
    "rider_offline": {"offline-routing"},
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def download_private_evidence(path: Path, env: dict) -> str:
    object_path = env.get("QG_TESTING_EVIDENCE_OBJECT_PATH", "")
    expected = env.get("QG_TESTING_EVIDENCE_BUNDLE_SHA256", "").lower()
    key = env.get("QG_PLAY_TESTING_SERVICE_ROLE_KEY", "")
    require(bool(re.fullmatch(r"[0-9a-f]{64}", expected)), "Private evidence SHA-256 required")
    require(bool(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9/_-]*\.zip", object_path))
            and not any(not part or part in (".", "..") for part in object_path.split("/")),
            "Invalid private Testing evidence object path")
    require(bool(key), "Dedicated Testing evidence access configuration missing")
    url = gate.BACKEND + "/storage/v1/object/authenticated/queuego-native-release-evidence/" + urllib.parse.quote(object_path, safe="/")
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + key, "apikey": key})
    class RejectRedirects(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            raise ValueError("Testing storage redirect refused")
    opener = urllib.request.build_opener(RejectRedirects())
    total = 0
    digest = hashlib.sha256()
    with opener.open(request, timeout=60) as response, path.open("wb") as out:
        while chunk := response.read(1024 * 1024):
            total += len(chunk)
            require(total <= MAX_ZIP_BYTES, "Private Testing evidence exceeds allowed size")
            digest.update(chunk)
            out.write(chunk)
    require(total > 0 and digest.hexdigest() == expected, "Private evidence bundle digest mismatch")
    return expected


def check_ci_run(run: dict, source: str, run_id: str, path: str) -> None:
    require(str(run.get("id")) == run_id and run.get("head_sha") == source,
            "CI evidence does not match exact Testing source")
    require(run.get("head_branch") in CI_BRANCHES and run.get("path") == path,
            "CI evidence is not from the trusted workflow")
    require(run.get("event") in ("push", "pull_request", "workflow_dispatch") and
            run.get("status") == "completed" and run.get("conclusion") == "success",
            "Required exact-source CI run has not passed")


def check_ci_jobs(jobs: list, kind: str, head_branch: str) -> None:
    required = CI_REQUIRED_JOBS.get(kind)
    require(required is not None, "Unknown required CI workflow")
    require(head_branch in CI_BRANCHES, "Untrusted CI job source branch")
    # Testing refs deliberately skip the Production-configured native-pilot job.
    # Require the actual isolation contract plus all existing role/RPC checks;
    # the independent raw authenticated/runtime proof gate remains mandatory.
    isolated_native = kind == "native" and head_branch != "main"
    if isolated_native:
        required = (required - {"native-pilot"}) | {"play-testing-isolation-contract"}
    require(isinstance(jobs, list), "GitHub Actions job list is unavailable")
    by_name = {}
    for job in jobs:
        name = job.get("name") if isinstance(job, dict) else None
        if name in required or (isolated_native and name == "native-pilot"):
            require(name not in by_name, "Duplicate required CI job: " + name)
            by_name[name] = job
    for name in required:
        job = by_name.get(name)
        require(job is not None and job.get("status") == "completed" and
                job.get("conclusion") == "success",
                "Required exact-source CI job has not passed: " + kind + "/" + name)
    if isolated_native:
        pilot = by_name.get("native-pilot")
        require(pilot is not None and pilot.get("status") == "completed" and
                pilot.get("conclusion") == "skipped",
                "Production-configured native-pilot must be skipped on isolated Testing refs")


def verify_ci(source: str, env: dict) -> dict:
    result = {}
    for kind, path in CI_PATHS.items():
        run_id = env.get("QG_TESTING_" + kind.upper() + "_RUN_ID", "")
        require(bool(re.fullmatch(r"[1-9][0-9]*", run_id)), "Missing required CI run ID: " + kind)
        run = gate.read_json(gate.command(["gh", "api", f"repos/{gate.REPO}/actions/runs/{run_id}"]).encode())
        check_ci_run(run, source, run_id, path)
        jobs_data = gate.read_json(
            gate.command(["gh", "api", f"repos/{gate.REPO}/actions/runs/{run_id}/jobs?per_page=100"]).encode()
        )
        check_ci_jobs(jobs_data.get("jobs"), kind, run["head_branch"])
        result[kind] = run_id
        if kind in ("customer_runtime", "rider_offline"):
            artifact_data = gate.read_json(gate.command(["gh", "api", f"repos/{gate.REPO}/actions/runs/{run_id}/artifacts?per_page=100"]).encode())
            artifacts = {x.get("name") for x in artifact_data.get("artifacts", []) if
                         x.get("expired") is False and isinstance(x.get("size_in_bytes"), int)
                         and x["size_in_bytes"] > 0}
            required = ({f"customer-p0-api-{api}" for api in (26, 30, 33, 35)} if kind == "customer_runtime" else
                        {f"rider-offline-routing-{source}", f"rider-unreleased-country-part00-{source}"})
            require(required <= artifacts, "Required actual CI artifacts unavailable: " + kind)
    return result


def read_bundle(bundle: Path, output: Path, source: str, run_id: str, env: dict,
                firebase_root: Path, bundle_sha: str, ci_runs: dict) -> None:
    root_names = {"testing-release-evidence.json"} | {c + ".json" for c in gate.REQUIRED_CHECKS}
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="testing-evidence-validated-") as temporary:
        stage = Path(temporary)
        with zipfile.ZipFile(bundle) as archive:
            infos = archive.infolist()
            names = {i.filename for i in infos}
            require(len(names) == len(infos) and len(infos) <= 256 and root_names <= names,
                    "Missing or duplicated Testing evidence members")
            require(sum(i.file_size for i in infos) <= MAX_RAW_BYTES, "Testing proof exceeds size limit")
            for info in infos:
                require(not info.is_dir() and info.file_size > 0 and not stat.S_ISLNK(info.external_attr >> 16),
                        "Empty or unsafe evidence member")
                if info.filename not in root_names:
                    require(bool(re.fullmatch(r"proofs/[a-z0-9_]+/[a-zA-Z0-9_-]+\.(?:json|txt|xml|png|jpg|jpeg|log|mp4)", info.filename)),
                            "Unsafe or unexpected raw proof member")
            for name in root_names:
                require(archive.getinfo(name).file_size <= 4 * 1024 * 1024,
                        "Evidence document too large")
                (stage / name).write_bytes(archive.read(name))
            manifest = gate.read_json((stage / "testing-release-evidence.json").read_bytes())
            require(manifest.get("certification_run_id") in (None, "", run_id),
                    "Evidence already bound to another certification run")
            require(manifest.get("reviewed_by_operator") is True,
                    "Actual Testing evidence must be reviewed by the responsible operator")
            manifest["certification_run_id"] = run_id
            (stage / "testing-release-evidence.json").write_text(json.dumps(manifest), encoding="utf-8")
            gate.validate_evidence(stage, source, run_id, env, firebase_root)
            used = set()
            clean_reports = {}
            raw_counts = {}
            for check, flags in gate.REQUIRED_CHECKS.items():
                name = check + ".json"
                report = gate.read_json((stage / name).read_bytes())
                raw_proofs = report.get("raw_evidence")
                require(isinstance(raw_proofs, list) and 1 <= len(raw_proofs) <= 32,
                        "Missing actual raw proof for " + check)
                for item in raw_proofs:
                    require(isinstance(item, dict), "Malformed raw proof record")
                    file = item.get("file")
                    require(isinstance(file, str) and file.startswith("proofs/" + check + "/") and
                            file in names and file not in used, "Raw proof file is missing or reused")
                    raw = archive.read(file)
                    require(type(item.get("bytes")) is int and item["bytes"] == len(raw) and
                            item.get("sha256") == gate.sha(raw), "Raw proof digest mismatch")
                    used.add(file)
                raw_counts[check] = len(raw_proofs)
                clean = {key: report[key] for key in ("check", "result", "source_sha", "scope", "testing_project_ref")}
                clean["checks"] = {flag: report["checks"][flag] for flag in flags}
                data = (json.dumps(clean, indent=2) + "\n").encode()
                (output / name).write_bytes(data)
                clean_reports[check] = {"file": name, "sha256": gate.sha(data)}
            require(used == names - root_names, "Unreferenced raw proof member")
            # Do not place raw photos/logs or unknown fields in public-repo CI artifacts.
            clean_manifest = {key: manifest[key] for key in (
                "schema_version", "result", "scope", "production_certified", "source_sha",
                "certification_run_id", "testing_project_ref", "backend_url", "publishable_key_sha256",
                "map_service_base_url", "signing_certificate_sha256", "version_name")}
            clean_manifest["apps"] = {role: {key: manifest["apps"][role][key] for key in
                                        ("application_id", "version_code", "observed_play_max_version_code")}
                                      for role in gate.ROLES}
            clean_manifest["firebase"] = {"project_id": manifest["firebase"]["project_id"],
                                          "config_sha256": manifest["firebase"]["config_sha256"]}
            clean_manifest["reports"] = clean_reports
            clean_manifest["private_evidence_sha256"] = bundle_sha
            clean_manifest["raw_proof_counts"] = raw_counts
            clean_manifest["ci_run_ids"] = ci_runs
            (output / "testing-release-evidence.json").write_text(json.dumps(clean_manifest, indent=2) + "\n")
            gate.validate_evidence(output, source, run_id, env, firebase_root)


def main(output: Path) -> None:
    env = dict(os.environ)
    require(env.get("GITHUB_ACTIONS") == "true" and env.get("GITHUB_REPOSITORY") == gate.REPO and
            env.get("GITHUB_EVENT_NAME") == "workflow_dispatch" and bool(env.get("GH_TOKEN")),
            "Trusted explicit Testing certification context required")
    require(env.get("GITHUB_REF") in {"refs/heads/" + x for x in gate.BRANCHES}, "Untrusted certification source")
    source = gate.command(["git", "rev-parse", "HEAD"]).strip()
    require(source == env.get("GITHUB_SHA"), "Certification source SHA mismatch")
    run_id = env.get("GITHUB_RUN_ID", "")
    require(bool(re.fullmatch(r"[1-9][0-9]*", run_id)), "Missing actual certification run ID")
    runs = verify_ci(source, env)
    with tempfile.TemporaryDirectory(prefix="private-testing-proof-") as temp:
        archive = Path(temp) / "evidence.zip"
        digest = download_private_evidence(archive, env)
        read_bundle(archive, output, source, run_id, env, gate.ROOT / "native-android", digest, runs)
    print("Verified private Testing proof and exact-source CI; no Production certification claimed")


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            raise ValueError("usage: certify-play-testing-evidence.py OUTPUT")
        main(Path(sys.argv[1]))
    except (ValueError, OSError, TypeError, KeyError, zipfile.BadZipFile) as exc:
        raise SystemExit("Testing certification failed: " + (str(exc) if isinstance(exc, ValueError) else "Required evidence unavailable"))
    except Exception:
        raise SystemExit("Testing certification failed: trusted workflow or evidence unavailable")
