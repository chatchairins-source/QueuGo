"""Fail-closed verifier for Play Testing only; never certifies Production."""
from __future__ import annotations

import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
REPO = "chatchairins-source/QueuGo"
PROJECT = "ddauuodnxnclabevwmgu"
BACKEND = f"https://{PROJECT}.supabase.co"
TESTING_MAP_HOST = "queuego-map-testing.onrender.com"
SCOPE = "GOOGLE_PLAY_TESTING_ONLY"
CERT_WORKFLOW = ".github/workflows/native-play-testing-certification.yml"
ARTIFACT = "queuego-native-play-testing-certification"
BRANCHES = {"main", "work/play-testing-backend-20261128", "work/play-testing-merchant-managed-20261202"}
ROLES = ("customer", "merchant", "rider")
REQUIRED_CHECKS = {
    "backend_isolation": ("dedicated_project", "no_production_access", "no_real_customer_data", "no_real_money", "rls_enabled"),
    "authenticated_e2e": ("customer", "merchant", "rider", "checkout", "merchant_preparation", "rider_claim", "pickup_proof", "delivery_proof", "synthetic_settlement"),
    "storage": ("actual_upload", "actual_download", "owner_scope", "private_evidence", "fixture_cleanup"),
    "native_runtime": ("customer", "merchant", "rider", "api_30", "api_newer", "no_webview", "registration_upload", "foreground_background"),
    "offline_routing": ("exact_source", "verified_asset_pack", "offline_route_runtime"),
    "firebase": ("three_packages", "dedicated_test_project", "no_production_push"),
    "security_review": ("role_authorization", "rls_review", "no_security_bypass", "no_embedded_server_keys", "no_production_endpoint"),
    "play_preflight": ("package_ids", "version_codes", "privacy", "data_safety", "account_deletion", "existing_upload_key"),
}


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fingerprint(value: str) -> str:
    normal = value.replace(":", "").strip().lower()
    require(bool(re.fullmatch(r"[0-9a-f]{64}", normal)), "Invalid signing SHA-256")
    return normal


def safe_report(root: Path, name: str) -> bytes:
    require(bool(re.fullmatch(r"[a-z0-9_-]+\.json", name)), "Invalid evidence filename")
    path = root / name
    require(path.is_file() and not path.is_symlink(), "Required evidence file missing")
    require(path.stat().st_size <= 4 * 1024 * 1024, "Evidence file too large")
    return path.read_bytes()


def read_json(data: bytes) -> dict:
    def unique(pairs):
        obj = {}
        for key, value in pairs:
            require(key not in obj, "Duplicate JSON key")
            obj[key] = value
        return obj
    obj = json.loads(data, object_pairs_hook=unique)
    require(isinstance(obj, dict), "Evidence document must be an object")
    return obj


def check_https_origin(value: str) -> None:
    p = urlsplit(value)
    require(p.scheme == "https" and bool(p.hostname) and not p.username and
            not p.password and not p.query and not p.fragment and
            p.path.rstrip("/") in ("", "/map-api") and p.port in (None, 443), "Invalid testing map origin")
    require(p.hostname.lower() == TESTING_MAP_HOST,
            "Only the dedicated QueueGo-Testing map host is allowed")
    try:
        ip = ipaddress.ip_address(p.hostname)
    except ValueError:
        return
    require(ip.is_global, "Testing map origin must be public HTTPS")


def validate_run(run: dict, source: str, run_id: str) -> None:
    require(str(run.get("id")) == run_id, "Certification run id mismatch")
    require(run.get("head_sha") == source and run.get("head_branch") in BRANCHES,
            "Certification must match exact trusted source")
    require(run.get("path") == CERT_WORKFLOW and run.get("event") == "workflow_dispatch",
            "Not a trusted Testing certification workflow")
    require(run.get("status") == "completed" and run.get("conclusion") == "success",
            "Testing certification has not passed")


def validate_evidence(root: Path, source: str, run_id: str, env: dict,
                      firebase_root: Path) -> None:
    manifest = read_json(safe_report(root, "testing-release-evidence.json"))
    expected = {
        "schema_version": 1, "result": "PASS", "scope": SCOPE,
        "production_certified": False, "source_sha": source,
        "certification_run_id": run_id, "testing_project_ref": PROJECT,
        "backend_url": BACKEND,
    }
    for key, value in expected.items():
        require(type(manifest.get(key)) is type(value) and manifest.get(key) == value,
                f"Testing certification metadata mismatch: {key}")
    require(env.get("QG_ENABLE_PLAY_TESTING_VARIANT") == "1", "Testing variant not explicitly enabled")
    require(env.get("QG_PLAY_TESTING_BACKEND_URL", "").rstrip("/") == BACKEND,
            "Incorrect isolated backend origin")
    public_key = env.get("QG_PLAY_TESTING_BACKEND_PUBLISHABLE_KEY", "")
    require(bool(re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]{9,4081}", public_key)) and
            public_key != "sb_publishable_Vn2Il4jp-iBtzNsGRNY8Lg_Tpvk2Vre",
            "A public Testing key is required")
    require(manifest.get("publishable_key_sha256") == sha(public_key.encode()),
            "Testing publishable key does not match certification")
    map_url = env.get("QG_MAP_SERVICE_BASE_URL", "")
    check_https_origin(map_url)
    require(manifest.get("map_service_base_url") == map_url,
            "Map configuration does not match Testing certification")
    cert = fingerprint(env.get("QG_ANDROID_SIGNING_CERT_SHA256", ""))
    require(manifest.get("signing_certificate_sha256") == cert,
            "Signing identity does not match Testing certification")
    version = env.get("QG_NATIVE_VERSION_NAME", "")
    require(bool(re.fullmatch(r"\d+\.\d+\.\d+", version)), "Invalid Testing versionName")
    require(manifest.get("version_name") == version, "Version name mismatch")
    apps = manifest.get("apps")
    require(isinstance(apps, dict) and set(apps) == set(ROLES), "Three exact app roles are required")
    configs = manifest.get("firebase")
    require(isinstance(configs, dict), "Missing dedicated Firebase evidence")
    firebase_project = configs.get("project_id")
    expected_firebase_project = env.get("QG_PLAY_TESTING_FIREBASE_PROJECT_ID", "").strip()
    require(isinstance(firebase_project, str) and bool(firebase_project) and
            bool(expected_firebase_project) and firebase_project == expected_firebase_project,
            "Firebase project is not the pinned dedicated QueueGo-Testing project")
    config_hashes = configs.get("config_sha256")
    require(isinstance(config_hashes, dict) and set(config_hashes) == set(ROLES),
            "Three Firebase config digests are required")
    for role in ROLES:
        app = apps[role]
        require(isinstance(app, dict) and app.get("application_id") == f"com.queuego.{role}",
                "Application ID mismatch")
        value = env.get(f"QG_{role.upper()}_VERSION_CODE", "")
        require(value.isdigit(), "Missing release versionCode")
        code = int(value)
        maximum = app.get("observed_play_max_version_code")
        require(type(maximum) is int and 0 <= maximum < code <= 2100000000 and
                type(app.get("version_code")) is int and app["version_code"] == code,
                "Testing versionCode must exceed observed Play maximum")
        cfg = firebase_root / role / "google-services.json"
        require(cfg.is_file() and not cfg.is_symlink(), "Missing validated test Firebase configuration")
        raw = cfg.read_bytes()
        require(sha(raw) == config_hashes[role], "Firebase configuration digest mismatch")
        document = read_json(raw)
        require(document.get("project_info", {}).get("project_id") == firebase_project,
                "Firebase project mismatch")
        clients = [x for x in document.get("client", []) if
                   x.get("client_info", {}).get("android_client_info", {}).get("package_name") == f"com.queuego.{role}"]
        require(len(clients) == 1 and bool(clients[0].get("client_info", {}).get("mobilesdk_app_id")),
                "Missing certified Firebase Android client")
    reports = manifest.get("reports")
    require(isinstance(reports, dict) and set(reports) == set(REQUIRED_CHECKS),
            "Missing required Testing evidence reports")
    for check, required in REQUIRED_CHECKS.items():
        record = reports[check]
        require(isinstance(record, dict) and record.get("file") == check + ".json",
                "Evidence report name mismatch")
        raw = safe_report(root, record["file"])
        require(record.get("sha256") == sha(raw), "Evidence report digest mismatch")
        report = read_json(raw)
        require(report.get("check") == check and report.get("result") == "PASS" and
                report.get("source_sha") == source and report.get("scope") == SCOPE and
                report.get("testing_project_ref") == PROJECT,
                "Evidence report identity mismatch")
        checks = report.get("checks")
        require(isinstance(checks, dict) and all(checks.get(flag) is True for flag in required),
                f"Required Testing checks incomplete: {check}")


def command(args: list[str], timeout: int = 90) -> str:
    result = subprocess.run(args, check=True, capture_output=True, text=True,
                            timeout=timeout, cwd=ROOT)
    return result.stdout


def main() -> None:
    env = dict(os.environ)
    require(env.get("GITHUB_ACTIONS") == "true" and env.get("GITHUB_REPOSITORY") == REPO and
            bool(env.get("GH_TOKEN")), "Trusted GitHub Actions context is required")
    require(env.get("GITHUB_REF") in {"refs/heads/" + b for b in BRANCHES}, "Untrusted packaging branch")
    run_id = env.get("QG_PLAY_TESTING_CERTIFICATION_RUN_ID", "")
    require(bool(re.fullmatch(r"[1-9][0-9]*", run_id)), "Missing Testing certification run id")
    source = command(["git", "rev-parse", "HEAD"]).strip()
    require(bool(re.fullmatch(r"[0-9a-f]{40}", source)) and env.get("GITHUB_SHA") == source,
            "Packaging source identity mismatch")
    run = read_json(command(["gh", "api", f"repos/{REPO}/actions/runs/{run_id}"]).encode())
    validate_run(run, source, run_id)
    data = read_json(command(["gh", "api", f"repos/{REPO}/actions/runs/{run_id}/artifacts?per_page=100"]).encode())
    artifacts = [x for x in data.get("artifacts", []) if x.get("name") == ARTIFACT
                 and x.get("expired") is False and type(x.get("size_in_bytes")) is int
                 and x["size_in_bytes"] > 0]
    require(len(artifacts) == 1, "Verified Testing certification artifact unavailable")
    with tempfile.TemporaryDirectory(prefix="queuego-testing-cert-") as temp:
        command(["gh", "run", "download", run_id, "--repo", REPO,
                 "--name", ARTIFACT, "--dir", temp], timeout=180)
        validate_evidence(Path(temp), source, run_id, env, ROOT / "native-android")
        certified = read_json(safe_report(Path(temp), "testing-release-evidence.json"))
        require(bool(re.fullmatch(r"[0-9a-f]{64}", str(certified.get("private_evidence_sha256", "")))),
                "Missing private proof bundle digest")
        counts = certified.get("raw_proof_counts")
        require(isinstance(counts, dict) and set(counts) == set(REQUIRED_CHECKS) and
                all(type(n) is int and 1 <= n <= 32 for n in counts.values()),
                "Missing verified raw Testing proofs")
        ci_runs = certified.get("ci_run_ids")
        require(isinstance(ci_runs, dict) and set(ci_runs) == {"rc", "native", "customer_runtime", "rider_offline"} and
                all(isinstance(x, str) and re.fullmatch(r"[1-9][0-9]*", x) for x in ci_runs.values()),
                "Missing trusted exact-source CI provenance")
        require(ci_runs["rider_offline"] == env.get("QG_REQUIRED_OFFLINE_RUN_ID"),
                "Signed Rider bundle must use the certification-linked offline run")
    for name in ("QG_ANDROID_KEYSTORE_PATH", "QG_ANDROID_STORE_PASSWORD",
                 "QG_ANDROID_KEY_ALIAS", "QG_ANDROID_KEY_PASSWORD"):
        require(bool(env.get(name)), "Existing upload-key signing configuration incomplete")
    require(Path(env["QG_ANDROID_KEYSTORE_PATH"]).is_file(), "Existing keystore unavailable")
    listing = command(["keytool", "-J-Duser.language=en", "-J-Duser.country=US",
                       "-list", "-v", "-keystore", env["QG_ANDROID_KEYSTORE_PATH"],
                       "-alias", env["QG_ANDROID_KEY_ALIAS"], "-storepass:env",
                       "QG_ANDROID_STORE_PASSWORD"])
    require("PrivateKeyEntry" in listing, "Original signing alias must be a private-key entry")
    match = re.search(r"SHA256:\s*([0-9A-Fa-f:]+)", listing)
    require(bool(match) and fingerprint(match.group(1)) == fingerprint(env["QG_ANDROID_SIGNING_CERT_SHA256"]),
            "Keystore certificate differs from certified upload key")
    print("Verified exact-source Play Testing evidence and existing upload identity; not Production certification")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError, TypeError, KeyError) as exc:
        # Subprocess diagnostics can contain sensitive environment details.
        message = str(exc) if isinstance(exc, ValueError) else "Required trusted evidence or tool unavailable"
        raise SystemExit("Play Testing gate refused packaging: " + message)
