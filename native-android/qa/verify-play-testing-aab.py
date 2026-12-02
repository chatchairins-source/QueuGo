"""Verify real per-role non-debuggable signed Testing AABs; never certify Production."""
from __future__ import annotations
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SPEC = importlib.util.spec_from_file_location("native_artifacts", HERE / "verify-native-release-artifacts.py")
native = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(native)
ROLES = {"customer": "QueueGo-release.aab", "merchant": "QueueMarket-release.aab", "rider": "QueueRider-release.aab"}
SCOPE = "GOOGLE_PLAY_TESTING_ONLY"
PROJECT = "ddauuodnxnclabevwmgu"


def require(condition, message):
    if not condition:
        raise ValueError(message)




def verify_manifest_metadata(xml: str, role: str, version_code: str, version_name: str) -> dict:
    try:
        manifest = ET.fromstring(xml)
    except ET.ParseError as error:
        raise ValueError("invalid Testing AAB manifest XML") from error
    android = "{http://schemas.android.com/apk/res/android}"
    require(manifest.tag == "manifest", "invalid Testing AAB manifest root")
    require(manifest.get("package") == f"com.queuego.{role}", "Testing AAB applicationId mismatch")
    require(manifest.get(android + "versionCode") == version_code, "Testing AAB versionCode mismatch")
    require(manifest.get(android + "versionName") == version_name, "Testing AAB versionName mismatch")
    return native.verify_bundle_runtime_manifest(xml, role)

def verify(role: str, output: Path) -> None:
    require(role in ROLES, "Unknown role")
    source = native.run(["git", "rev-parse", "HEAD"]).strip()
    require(source == os.environ.get("GITHUB_SHA") and bool(re.fullmatch(r"[0-9a-f]{40}", source)), "Exact source identity required")
    cert = os.environ.get("QG_ANDROID_SIGNING_CERT_SHA256", "").replace(":", "").lower()
    require(bool(re.fullmatch(r"[0-9a-f]{64}", cert)), "Expected upload certificate is required")
    code = os.environ.get(f"QG_{role.upper()}_VERSION_CODE", "")
    version = os.environ.get("QG_NATIVE_VERSION_NAME", "")
    require(code.isdigit() and 0 < int(code) <= 2100000000 and bool(re.fullmatch(r"\d+\.\d+\.\d+", version)), "Certified version metadata required")
    directory = ROOT / "native-android" / role / "build/outputs/bundle/playTesting"
    files = list(directory.glob("*.aab"))
    require(len(files) == 1 and files[0].is_file() and files[0].stat().st_size > 0, "Exactly one real Testing AAB is required")
    aab = files[0]
    bundletool = Path(os.environ.get("QG_BUNDLETOOL_JAR", ""))
    expected_tool = os.environ.get("QG_BUNDLETOOL_SHA256", "")
    require(bool(re.fullmatch(r"[0-9a-f]{64}", expected_tool)) and bundletool.is_file() and native.sha256(bundletool) == expected_tool, "Verified bundletool is required")
    java = ["java", "-jar", str(bundletool)]
    native.run(java + ["validate", f"--bundle={aab}"])
    cfg = native.run(java + ["dump", "config", f"--bundle={aab}"])
    require("PAGE_ALIGNMENT_16K" in cfg, "AAB 16 KB alignment required")
    pkg = f"com.queuego.{role}"
    manifest = native.run(java + ["dump", "manifest", f"--bundle={aab}", "--module=base"])
    runtime = verify_manifest_metadata(manifest, role, code, version)
    verified = native.run(["jarsigner", "-J-Duser.language=en", "-J-Duser.country=US", "-verify", str(aab)])
    require("jar verified." in verified.lower() and "unsigned entries" not in verified.lower() and "jar is unsigned" not in verified.lower(), "AAB signature not fully verified")
    certificate = native.run(["keytool", "-J-Duser.language=en", "-J-Duser.country=US", "-printcert", "-jarfile", str(aab)])
    matches = native.KEYTOOL_SHA256_RE.findall(certificate)
    require(bool(matches) and matches[0].replace(":", "").lower() == cert, "AAB signing certificate mismatch")
    output.mkdir(parents=True, exist_ok=True)
    target = output / ROLES[role]
    shutil.copyfile(aab, target)
    digest = native.sha256(target)
    require(native.sha256(aab) == digest, "AAB copy digest mismatch")
    result = {"scope": SCOPE, "production_certified": False, "testing_project_ref": PROJECT,
              "source_sha": source, "certification_run_id": os.environ["QG_PLAY_TESTING_CERTIFICATION_RUN_ID"],
              "role": role, "application_id": pkg, "version_code": int(code), "version_name": version,
              "file": target.name, "bytes": target.stat().st_size, "sha256": digest,
              "signing_certificate_sha256": cert, "jarsigner_verified": True,
              "bundletool_validated": True, "aab_page_alignment_16kb": True, **runtime}
    (output / "ROLE-MANIFEST.json").write_text(json.dumps(result, indent=2) + "\n")
    (output / "SHA256SUMS.txt").write_text(f"{digest}  {target.name}\n")
    print(json.dumps(result, sort_keys=True))


def collect(inputs: Path, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    source = native.run(["git", "rev-parse", "HEAD"]).strip()
    require(source == os.environ.get("GITHUB_SHA"), "Exact collection source mismatch")
    apps = {}
    sums = []
    cert = os.environ["QG_ANDROID_SIGNING_CERT_SHA256"].replace(":", "").lower()
    for role, filename in ROLES.items():
        directory = inputs / role
        manifest = json.loads((directory / "ROLE-MANIFEST.json").read_text())
        aab = directory / filename
        require(manifest.get("scope") == SCOPE and manifest.get("production_certified") is False
                and manifest.get("testing_project_ref") == PROJECT and manifest.get("source_sha") == source
                and manifest.get("certification_run_id") == os.environ["QG_PLAY_TESTING_CERTIFICATION_RUN_ID"]
                and manifest.get("role") == role and manifest.get("file") == filename
                and manifest.get("application_id") == f"com.queuego.{role}"
                and manifest.get("version_name") == os.environ["QG_NATIVE_VERSION_NAME"]
                and manifest.get("version_code") == int(os.environ[f"QG_{role.upper()}_VERSION_CODE"])
                and manifest.get("signing_certificate_sha256") == cert
                and all(manifest.get(k) is True for k in ("jarsigner_verified", "bundletool_validated", "aab_non_debuggable", "aab_page_alignment_16kb")),
                "Role artifact provenance or verified metadata mismatch")
        require(aab.is_file() and not aab.is_symlink() and aab.stat().st_size == manifest.get("bytes")
                and native.sha256(aab) == manifest.get("sha256"), "Role bundle digest mismatch")
        shutil.copyfile(aab, output / filename)
        require(native.sha256(output / filename) == manifest["sha256"], "Collected bundle digest mismatch")
        apps[role] = manifest
        sums.append(f"{manifest['sha256']}  {filename}")
    (output / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n")
    (output / "PLAY-UPLOAD-MANIFEST.json").write_text(json.dumps({
        "scope": SCOPE, "production_certified": False, "source_sha": source,
        "testing_project_ref": PROJECT, "certification_run_id": os.environ["QG_PLAY_TESTING_CERTIFICATION_RUN_ID"],
        "build_run_id": os.environ.get("GITHUB_RUN_ID"), "apps": apps}, indent=2) + "\n")


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[1] not in ("verify", "collect"):
        raise SystemExit("usage: verify-play-testing-aab.py verify ROLE OUTPUT | collect INPUT OUTPUT")
    if sys.argv[1] == "verify":
        verify(sys.argv[2], Path(sys.argv[3]))
    else:
        collect(Path(sys.argv[2]), Path(sys.argv[3]))
