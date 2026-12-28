"""Validate actual signed files, without claiming device or Play acceptance."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("artifact_checks", ROOT / "native-android/qa/verify-native-release-artifacts.py")
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)
spec2 = importlib.util.spec_from_file_location("build_inputs", ROOT / "native-android/qa/verify-production-build-inputs.py")
inputs = importlib.util.module_from_spec(spec2)
spec2.loader.exec_module(inputs)
roles = {"customer": "QueueGo-Customer-Release", "merchant": "QueueMarket-Release", "rider": "QueueRider-Release"}
selected_roles = os.environ.get("QG_RELEASE_ROLES", "all")
if selected_roles not in ("all", "merchant"):
    raise ValueError("Unsupported release application scope")
if selected_roles == "merchant":
    roles = {"merchant": roles["merchant"]}
archive_name = "QueueMarket-Production-Release.zip" if selected_roles == "merchant" else "QueueGo-Production-Release-All-Apps.zip"
out = Path(os.environ["RUNNER_TEMP"]) / "production-release-files"
out.mkdir(exist_ok=True)
tool = os.environ["QG_BUNDLETOOL_JAR"]
if checks.sha256(Path(tool)) != "a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29":
    raise ValueError("Bundletool checksum mismatch")
manifest = {"source_sha": os.environ["GITHUB_SHA"], "backend": "pkypiqhlrmzocysgeqew",
            "device_tested": False, "play_uploaded": False, "play_version_history_verified": False,
            "certified_for_public_launch": False, "verification_source_sha": os.environ.get("VERIFICATION_SOURCE_SHA", os.environ["GITHUB_SHA"]), "build_run_id": os.environ.get("ORIGINAL_BUILD_RUN_ID", os.environ.get("GITHUB_RUN_ID")), "release_roles": list(roles), "archive_name": archive_name, "files": {}}


def run(args):
    return subprocess.check_output(args, text=True, stderr=subprocess.STDOUT)


for role, filename in roles.items():
    for extension in ("apk", "aab"):
        path = ROOT / f"native-android/{role}/build/outputs" / (f"apk/release/{role}-release.apk" if extension == "apk" else f"bundle/release/{role}-release.aab")
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError("Missing release file: " + str(path))
        checks.verify_packaged_backend(path, bundle=extension == "aab")
        with zipfile.ZipFile(path) as z:
            if z.testzip() is not None or len(z.namelist()) != len(set(z.namelist())):
                raise ValueError("Invalid release ZIP structure")
            if role == "merchant":
                prefix = "base/assets/" if extension == "aab" else "assets/"
                if z.read(prefix + "delivery-ticket.js") != (ROOT / "merchant/delivery-ticket.js").read_bytes():
                    raise ValueError("Merchant must package the exact Web Delivery receipt renderer")
                if prefix + "delivery-print.html" not in z.namelist():
                    raise ValueError("Merchant Delivery print entry point missing")
        if extension == "apk":
            signature = run([checks.android_build_tool("apksigner"), "verify", "--verbose", "--print-certs", str(path)])
            digests = re.findall(r"^[^\n]*certificate SHA-256 digest:\s*([0-9a-fA-F:]+)\s*$", signature, re.MULTILINE)
            normalized = {value.replace(":", "").lower() for value in digests}
            if normalized != {inputs.EXPECTED_CERT}:
                print(signature)  # Public certificate details only; no signing credentials.
                raise ValueError("Release APK signing identity mismatch")
            badging = run([checks.android_build_tool("aapt"), "dump", "badging", str(path)])
            match = checks.PACKAGE_RE.search(badging)
            if not match or match["package"] != "com.queuego." + role or "application-debuggable" in badging:
                raise ValueError("Release APK package or debuggable mismatch")
            code, version = match["code"], match["name"]
        else:
            run(["java", "-jar", tool, "validate", "--bundle=" + str(path)])
            verified = run(["jarsigner", "-J-Duser.language=en", "-verify", str(path)])
            if "jar verified" not in verified or "unsigned entries" in verified.lower():
                raise ValueError("AAB signature invalid")
            certs = run(["keytool", "-J-Duser.language=en", "-printcert", "-jarfile", str(path)])
            cert = re.search(r"SHA256:\s*([0-9A-Fa-f:]+)", certs)
            if not cert or cert[1].replace(":", "").lower() != inputs.EXPECTED_CERT:
                raise ValueError("AAB signing identity mismatch")
            xml = run(["java", "-jar", tool, "dump", "manifest", "--bundle=" + str(path), "--module=base"])
            checks.verify_bundle_runtime_manifest(xml, role)
            config = run(["java", "-jar", tool, "dump", "config", "--bundle=" + str(path)])
            if "PAGE_ALIGNMENT_16K" not in config:
                raise ValueError("AAB must use 16 KB page alignment")
            root = ET.fromstring(xml)
            if root.get("package") != "com.queuego." + role:
                raise ValueError("AAB package mismatch")
            android = "{http://schemas.android.com/apk/res/android}"
            code, version = root.get(android + "versionCode"), root.get(android + "versionName")
            if role == "rider":
                data_spec = importlib.util.spec_from_file_location("country_data", ROOT / "native-android/qa/stage-play-rider-assets.py")
                data = importlib.util.module_from_spec(data_spec)
                data_spec.loader.exec_module(data)
                with zipfile.ZipFile(path) as z:
                    for member, original in data.FILES.items():
                        pack = "rider_country_map" if "/maps/" in member else "rider_country_routing"
                        name = pack + "/" + member
                        with z.open(name) as stream:
                            digest = hashlib.file_digest(stream, "sha256").hexdigest()
                        with zipfile.ZipFile(ROOT / "native-android/rider/build/outputs/apk/release/rider-release.apk") as release_apk:
                            with release_apk.open(member) as stream:
                                apk_digest = hashlib.file_digest(stream, "sha256").hexdigest()
                        if digest != apk_digest or "base/" + member in z.namelist():
                            raise ValueError("Rider offline pack data mismatch")
        if code != os.environ["QG_" + role.upper() + "_VERSION_CODE"] or version != os.environ["QG_NATIVE_VERSION_NAME"]:
            raise ValueError("Android version metadata mismatch")
        target = out / (filename + "." + extension)
        shutil.copyfile(path, target)
        manifest["files"][target.name] = {"sha256": checks.sha256(target), "bytes": target.stat().st_size,
                                            "signature_verified": True, "non_debuggable": True}
with zipfile.ZipFile(out / archive_name, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
    for filename in manifest["files"]:
        z.write(out / filename, filename)
(out / "BUILD-STATUS.json").write_text(json.dumps(manifest, indent=2) + "\n")
print(f"{len(roles) * 2} signed Production release files verified and packaged; Play/device acceptance pending")
