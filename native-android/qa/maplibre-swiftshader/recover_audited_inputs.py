"""Recover exactly the previously audited public MapLibre dependency inputs.

The outer artifact and all four inner files are pinned. This does not certify
any APK: prepare-repository.py and exact-source runtime acceptance still run.
"""
import argparse
import hashlib
from pathlib import Path
import zipfile

ARTIFACT_BYTES = 25264777
ARTIFACT_SHA256 = "44ca8b7f1cc00f7a37559205706d72e760c93eeddc71a029241f1dc01dc62e0f"
INPUTS = {
    "x86_64.zip": "d26a429791c6e1b08ff0e738f225fd990f767e42646519b62c90ee62791c3b8a",
    "arm64-v8a.zip": "81c79af1e06cd29a32c1a54cf5042a31c1ad4ecc6cb9f57eac9f8e2d277da63d",
    "baseline.aar": "4a6762e878ae8f392a27d89138c19196a519121d1449f824e542058147a8a072",
    "baseline.pom": "56349b4aae6f886c5a2befeaeb375e28c91cd457791555fd3a5851692d897de9",
}

def recover(archive, destination, expected_bytes, expected_sha, inputs):
    archive, destination = Path(archive), Path(destination)
    if archive.stat().st_size != expected_bytes:
        raise ValueError("Recovery artifact size mismatch")
    raw = archive.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected_sha:
        raise ValueError("Recovery artifact SHA-256 mismatch")
    if destination.is_symlink() or (destination.exists() and any(destination.iterdir())):
        raise ValueError("Recovery destination must be empty")
    verified = {}
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if len(entries) != len(inputs) or {e.filename for e in entries} != set(inputs):
            raise ValueError("Recovery artifact has missing, duplicate or unexpected entries")
        for entry in entries:
            if entry.is_dir() or entry.file_size > 64 * 1024 * 1024:
                raise ValueError("Unexpected dependency entry type or size")
            data = bundle.read(entry)
            if hashlib.sha256(data).hexdigest() != inputs[entry.filename]:
                raise ValueError("Recovery dependency SHA-256 mismatch: " + entry.filename)
            verified[entry.filename] = data
    destination.mkdir(parents=True, exist_ok=True)
    for name, data in verified.items():
        with (destination / name).open("xb") as out:
            out.write(data)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("destination")
    args = parser.parse_args()
    recover(args.archive, args.destination, ARTIFACT_BYTES, ARTIFACT_SHA256, INPUTS)
    print("Recovered four exact audited MapLibre inputs; independent assembly verification remains required")
