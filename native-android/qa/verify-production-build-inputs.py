"""Validate signed Production artifact inputs without certifying device acceptance."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
EXPECTED_CERT = "341d7767b68f4f151714bf13bfed79b9cb69181f2f8c1336a52939038181b994"


def verify():
    if os.environ.get("QG_PRODUCTION_FILES_ONLY") != "1":
        raise ValueError("Artifact-only Production build must be explicitly selected")
    if os.environ.get("GITHUB_REF") != "refs/heads/main":
        raise ValueError("Production artifacts require main")
    if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip() != os.environ.get("GITHUB_SHA"):
        raise ValueError("Build source must match the workflow SHA")
    if os.environ.get("QG_PILOT_TESTING_RELEASE") == "1" or any(os.environ.get(n) for n in ("QG_DEBUG_BACKEND_URL", "QG_DEBUG_BACKEND_PUBLISHABLE_KEY")):
        raise ValueError("Testing and Debug backend overrides are forbidden")
    if not re.fullmatch(r"\d+\.\d+\.\d+", os.environ.get("QG_NATIVE_VERSION_NAME", "")):
        raise ValueError("Explicit semantic version is required")
    for role in ("CUSTOMER", "MERCHANT", "RIDER"):
        code = os.environ.get("QG_" + role + "_VERSION_CODE", "")
        if not code.isdecimal() or not 0 < int(code) <= 2100000000:
            raise ValueError("Invalid Android versionCode")
    key = Path(os.environ.get("QG_ANDROID_KEYSTORE_PATH", ""))
    if not key.is_file() or key.stat().st_size == 0:
        raise ValueError("Existing release keystore is required")
    for name in ("QG_ANDROID_STORE_PASSWORD", "QG_ANDROID_KEY_ALIAS", "QG_ANDROID_KEY_PASSWORD"):
        if not os.environ.get(name):
            raise ValueError("Missing signing credential: " + name)
    listing = subprocess.check_output([
        "keytool", "-J-Duser.language=en", "-J-Duser.country=US", "-list", "-v",
        "-keystore", str(key), "-storepass:env", "QG_ANDROID_STORE_PASSWORD",
        "-alias", os.environ["QG_ANDROID_KEY_ALIAS"]], text=True, stderr=subprocess.DEVNULL)
    match = re.search(r"SHA256:\s*([0-9A-Fa-f:]+)", listing)
    if not match or match[1].replace(":", "").lower() != EXPECTED_CERT:
        raise ValueError("Release signer differs from verified existing identity")
    for role in ("customer", "merchant", "rider"):
        cfg = json.loads((ROOT / "native-android" / role / "google-services.json").read_text())
        project = cfg.get("project_info", {}).get("project_id", "")
        if not project or "testing" in project.lower():
            raise ValueError("Production Firebase configuration is required")
        clients = [c for c in cfg.get("client", []) if c.get("client_info", {}).get("android_client_info", {}).get("package_name") == "com.queuego." + role]
        if len(clients) != 1 or not clients[0].get("client_info", {}).get("mobilesdk_app_id"):
            raise ValueError("Missing unique Firebase client for " + role)
    print("Production artifact inputs verified; device acceptance and Play upload remain unverified")


if __name__ == "__main__":
    verify()
