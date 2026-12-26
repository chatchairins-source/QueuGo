"""Attest existing private Storage retention and unchanged passed restore source.

Reads metadata only. It never restores a database, uploads data, creates test
records, or treats a retained new snapshot as having been restored.
"""
import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.error
import urllib.request
import zipfile

BASE = "https://pkypiqhlrmzocysgeqew.supabase.co"
BUCKET = "queuego-native-release-evidence"
REPO = "chatchairins-source/QueuGo"
STAGE = "inputs"
spec = importlib.util.spec_from_file_location("reuse_restore", Path(__file__).with_name("reuse-restore-evidence.py"))
reuse = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reuse)


def manifest_document(payload):
    if len(payload) > 1024 * 1024:
        raise ValueError("Backup manifest is too large")
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        if archive.namelist() != ["manifest.json"] or archive.getinfo("manifest.json").file_size > 1024 * 1024:
            raise ValueError("Invalid backup manifest members")
        data = json.loads(archive.read("manifest.json"))
    if data.get("format") != "queuego-encrypted-backup-parts-v1":
        raise ValueError("Unsupported backup format")
    if not re.fullmatch(r"queuego-backup-[0-9]{8}T[0-9]{6}Z\.zip", str(data.get("archive", ""))):
        raise ValueError("Invalid encrypted archive identity")
    parts = data.get("parts")
    if not isinstance(parts, list) or not 1 <= len(parts) <= 512:
        raise ValueError("Invalid backup part count")
    total = 0
    for index, part in enumerate(parts):
        member = f"encrypted-archive.part{index:05d}"
        if part.get("member") != member or part.get("name") != member + ".zip":
            raise ValueError("Noncontiguous or unsafe backup parts")
        count = part.get("bytes")
        if type(count) is not int or not 0 < count <= 5 * 1024 * 1024:
            raise ValueError("Invalid part size")
        if index < len(parts) - 1 and count != 5 * 1024 * 1024:
            raise ValueError("Truncated non-final backup part")
        for field in ("sha256", "zip_sha256"):
            if not re.fullmatch(r"[0-9a-f]{64}", str(part.get(field, ""))):
                raise ValueError("Invalid part checksum")
        total += count
    if type(data.get("bytes")) is not int or total != data["bytes"]:
        raise ValueError("Backup byte inventory differs")
    if not re.fullmatch(r"[0-9a-f]{64}", str(data.get("sha256", ""))):
        raise ValueError("Invalid archive checksum")
    return data


def validate_objects(manifest, objects, manifest_size):
    names = {item["name"]: item for item in objects}
    if len(names) != len(objects) or set(names) != {"manifest.zip", *(p["name"] for p in manifest["parts"])}:
        raise ValueError("Retained backup parts are missing or ambiguous")
    if int(names["manifest.zip"]["metadata"]["size"]) != manifest_size:
        raise ValueError("Retained manifest size differs")
    for part in manifest["parts"]:
        # The pinned writer uses seekable ZIP_STORED with one ASCII member, no
        # extra fields, comment or data descriptor: 98 bytes plus two filenames.
        expected = part["bytes"] + 98 + 2 * len(part["member"])
        if int(names[part["name"]]["metadata"]["size"]) != expected:
            raise ValueError("Retained part size differs")


def main():
    global STAGE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata", type=Path)
    args = parser.parse_args()
    if os.environ.get("GITHUB_REPOSITORY") != REPO:
        raise SystemExit("::error::Unexpected backup repository")
    expected = None
    if args.metadata:
        expected = json.loads(args.metadata.read_text()).get("backup_storage")
        if not isinstance(expected, dict):
            raise SystemExit("::error::Certified private backup receipt is missing")

    def github(path):
        return json.loads(subprocess.check_output(["gh", "api", "repos/" + REPO + path], stderr=subprocess.DEVNULL))

    key = os.environ["QG_SUPABASE_SERVICE_ROLE_KEY"]
    headers = {"Authorization": "Bearer " + key, "apikey": key}

    def storage(path, body=None):
        request = urllib.request.Request(BASE + "/storage/v1/" + path,
            data=json.dumps(body).encode() if body is not None else None,
            headers={**headers, "Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.read(1024 * 1024 + 1)

    STAGE = "bucket_privacy"
    bucket = json.loads(storage("bucket/" + BUCKET))
    if bucket.get("id") != BUCKET or bucket.get("public") is not False:
        raise ValueError("Backup bucket is not private")

    def listing(prefix):
        return json.loads(storage("object/list/" + BUCKET,
            {"prefix": prefix.rstrip("/"), "limit": 1000, "offset": 0, "sortBy": {"column": "name", "order": "desc"}}))

    STAGE = "retention_discovery"
    if expected:
        retention_id = expected.get("retention_run_id")
        if type(retention_id) is not int or retention_id <= 0:
            raise ValueError("Invalid retention run identity")
    else:
        candidates = [int(item["name"]) for item in listing("backups/")
                      if re.fullmatch(r"[1-9][0-9]*", item.get("name", ""))]
        if not candidates:
            raise ValueError("No retained backup exists")
        retention_id = max(candidates)
    STAGE = "retention_identity"
    retention = github(f"/actions/runs/{retention_id}")
    jobs = github(f"/actions/runs/{retention_id}/jobs?per_page=100")["jobs"]
    if (retention.get("repository", {}).get("full_name") != REPO or
        retention.get("head_repository", {}).get("id") != retention.get("repository", {}).get("id") or
        retention.get("head_branch") != "main" or retention.get("path") != reuse.WORKFLOW or
        retention.get("event") != "workflow_dispatch" or retention.get("conclusion") != "success" or len(jobs) != 1):
        raise ValueError("Private retention run is not trusted and successful")
    steps = {s["name"]: s.get("conclusion") for s in jobs[0].get("steps", [])}
    for name in ("Retain and read back encrypted backup in existing private Storage",
                 "Verify encrypted artifact checksum before upload"):
        if steps.get(name) != "success":
            raise ValueError("Private retention or encrypted checksum check did not pass")
    if steps.get("Restore database") == "success" and steps.get("Restore and verify Storage objects") == "success":
        restore_id = retention_id
    else:
        if steps.get("Reuse passed restore evidence only for unchanged restoration source") != "success":
            raise ValueError("No attested prior restore")
        STAGE = "prior_restore_identity"
        # Actions job-log downloads are not required to attest passed steps.
        # Discover the actual earlier restore from immutable run/job metadata,
        # then independently bind its complete restoration source below.
        if expected:
            restore_id = expected.get("restore_run_id")
            if type(restore_id) is not int or restore_id <= 0:
                raise ValueError("Invalid certified restore identity")
        else:
            runs = github(f"/actions/workflows/{retention['workflow_id']}/runs?branch=main&event=workflow_dispatch&per_page=100")["workflow_runs"]
            restore_id = None
            for candidate in sorted(runs, key=lambda item: item["id"], reverse=True):
                if (candidate.get("status") != "completed" or candidate["id"] == retention_id or
                    candidate.get("created_at", "~") > retention["created_at"]):
                    continue
                candidate_jobs = github(f"/actions/runs/{candidate['id']}/jobs?per_page=100")["jobs"]
                try:
                    reuse.validate(candidate, candidate_jobs, REPO)
                except ValueError:
                    continue
                restore_id = candidate["id"]
                break
            if restore_id is None:
                raise ValueError("No actual passed prior restore exists")
    STAGE = "restore_identity"
    restore = github(f"/actions/runs/{restore_id}")
    restore_jobs = github(f"/actions/runs/{restore_id}/jobs?per_page=100")["jobs"]
    reuse.validate(restore, restore_jobs, REPO)

    def source(head, path):
        return subprocess.check_output(["git", "show", head + ":" + path], stderr=subprocess.DEVNULL)

    STAGE = "source_equivalence"
    for run in (restore, retention):
        head = run["head_sha"]
        if not re.fullmatch(r"[0-9a-f]{40}", head):
            raise ValueError("Invalid backup source identity")
        subprocess.run(["git", "fetch", "--no-tags", "--depth=1", "origin", head], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for path in (*reuse.SCRIPTS, "ops/normalize-backup-connection.py"):
        if source(restore["head_sha"], path) != source("HEAD", path):
            raise ValueError("Tested restore implementation changed")
    for name in ("Start clean local Supabase", "Restore database", "Restore and verify Storage objects"):
        if reuse.run_body(source(restore["head_sha"], reuse.WORKFLOW).decode(), name) != reuse.run_body(source("HEAD", reuse.WORKFLOW).decode(), name):
            raise ValueError("Tested restore commands changed")
    for path in ("ops/retain-private-backup.py", "ops/reuse-restore-evidence.py"):
        if source(retention["head_sha"], path) != source("HEAD", path):
            raise ValueError("Private retention implementation changed")

    STAGE = "manifest_discovery"
    directories = [item["name"] for item in listing(f"backups/{retention_id}/")
                   if re.fullmatch(r"queuego-backup-[0-9]{8}T[0-9]{6}Z", item.get("name", ""))]
    if len(directories) != 1:
        raise ValueError("No unique retained encrypted backup")
    prefix = f"backups/{retention_id}/{directories[0]}"
    manifest_path = prefix + "/manifest.zip"
    STAGE = "manifest_read"
    payload = storage("object/authenticated/" + BUCKET + "/" + manifest_path)
    manifest = manifest_document(payload)
    STAGE = "retained_object_inventory"
    validate_objects(manifest, listing(prefix + "/"), len(payload))
    receipt = {"project_ref": "pkypiqhlrmzocysgeqew", "bucket": BUCKET,
        "restore_run_id": restore_id, "retention_run_id": retention_id,
        "manifest_path": manifest_path, "manifest_sha256": hashlib.sha256(payload).hexdigest(),
        "archive_sha256": manifest["sha256"], "archive_bytes": manifest["bytes"],
        "snapshot_restored": restore_id == retention_id}
    if expected is not None and receipt != expected:
        raise ValueError("Certified private backup receipt changed")
    output = Path(os.environ["RUNNER_TEMP"]) / "private-storage-backup-receipt.json"
    output.write_text(json.dumps(receipt, sort_keys=True))
    with open(os.environ["GITHUB_ENV"], "a") as env:
        env.write(f"QG_CERTIFIED_BACKUP_RESTORE_RUN_ID={restore_id}\n")
        env.write(f"QG_BACKUP_STORAGE_RECEIPT={output}\n")
    print(f"Attested private encrypted retention {retention_id} and unchanged passed restore {restore_id}; no restore repeated")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        status = " HTTP=" + str(error.code) if isinstance(error, urllib.error.HTTPError) else ""
        raise SystemExit("::error::Private backup attestation failed: stage=" + STAGE + status +
                         "; raw errors and credentials suppressed") from None
