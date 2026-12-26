"""Retain every encrypted byte in bounded ZIP objects in the existing private bucket."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import urllib.error
import urllib.request
import zipfile

BASE = "https://pkypiqhlrmzocysgeqew.supabase.co"
BUCKET = "queuego-native-release-evidence"
PART_BYTES = 5 * 1024 * 1024


def zipped(name, content):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        archive.writestr(name, content)
    return output.getvalue()


def retain(archive, prefix, key, chunk_bytes=PART_BYTES):
    if not re.fullmatch(r"backups/[0-9]+/[A-Za-z0-9_.-]+", prefix):
        raise ValueError("Invalid private backup path")
    headers = {"Authorization": "Bearer " + key, "apikey": key}
    manifest = {"format": "queuego-encrypted-backup-parts-v1", "archive": archive.name,
                "bytes": archive.stat().st_size, "parts": []}
    original_hash = hashlib.sha256()
    restored_hash = hashlib.sha256()

    def upload_readback(name, payload):
        url = BASE + "/storage/v1/object/" + BUCKET + "/" + prefix + "/" + name
        request = urllib.request.Request(url, data=payload, method="POST",
            headers={**headers, "Content-Type": "application/zip", "x-upsert": "false"})
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                if response.status not in (200, 201):
                    raise ValueError("Unexpected upload status")
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=180) as response:
                returned = response.read(len(payload) + 1)
        except urllib.error.HTTPError as error:
            # Only the numeric status is public; response bodies can contain private data.
            raise RuntimeError("Private backup transfer failed: HTTP " + str(error.code)) from None
        if returned != payload:
            raise ValueError("Private backup part readback differs")
        return returned

    with archive.open("rb") as source:
        index = 0
        while chunk := source.read(chunk_bytes):
            member = f"encrypted-archive.part{index:05d}"
            name = member + ".zip"
            payload = zipped(member, chunk)
            returned = upload_readback(name, payload)
            with zipfile.ZipFile(io.BytesIO(returned)) as part:
                if part.namelist() != [member]:
                    raise ValueError("Unexpected backup part members")
                recovered = part.read(member)
            original_hash.update(chunk)
            restored_hash.update(recovered)
            manifest["parts"].append({"name": name, "member": member, "bytes": len(chunk),
                "sha256": hashlib.sha256(chunk).hexdigest(),
                "zip_sha256": hashlib.sha256(payload).hexdigest()})
            index += 1
    if not manifest["parts"] or restored_hash.digest() != original_hash.digest():
        raise ValueError("Reassembled encrypted archive checksum differs")
    manifest["sha256"] = original_hash.hexdigest()
    # Commit the manifest last: no completed backup receipt for partial transfers.
    upload_readback("manifest.zip", zipped("manifest.json", json.dumps(manifest, sort_keys=True).encode()))
    return manifest


def main():
    if os.environ.get("QG_SUPABASE_URL") != BASE:
        raise SystemExit("::error::Unexpected backup project")
    name = os.environ["QG_BACKUP_ARTIFACT"]
    if not re.fullmatch(r"queuego-backup-[0-9]{8}T[0-9]{6}Z", name):
        raise SystemExit("::error::Invalid backup artifact name")
    archive = Path(name + ".zip")
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_STORED) as output:
        for suffix in (".tar.gz.enc", ".tar.gz.enc.sha256"):
            source = Path(name + suffix)
            output.write(source, source.name)
    prefix = "backups/" + os.environ["GITHUB_RUN_ID"] + "/" + name
    try:
        manifest = retain(archive, prefix, os.environ["QG_SUPABASE_SERVICE_ROLE_KEY"])
    except Exception as error:
        message = str(error) if re.fullmatch(r"Private backup transfer failed: HTTP [0-9]{3}", str(error)) else "Private backup checksum or transfer failed"
        raise SystemExit("::error::" + message + "; no migration is permitted") from None
    print("Private encrypted backup retained; every part and reassembled checksum verified")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        summary.write("\nPrivate encrypted backup: " + BUCKET + "/" + prefix + "/manifest.zip\n")
        summary.write("Parts: " + str(len(manifest["parts"])) + "; archive SHA256: " + manifest["sha256"] + "\n")
        prior = os.environ.get("QG_REUSED_RESTORE_RUN_ID")
        summary.write(("Restore engine evidence reused from run " + prior +
                       "; this new snapshot was exported and retained, not restored again.\n") if prior else
                      "This encrypted snapshot passed database and Storage restore before retention.\n")


if __name__ == "__main__":
    main()
