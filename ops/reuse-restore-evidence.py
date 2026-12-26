"""Reuse passed restore checks only when their actual restore source is unchanged.

This does not attest that the newly exported snapshot was restored. Retention
receipts distinguish the old tested snapshot from the new encrypted export.
"""
import json
import os
import re
import subprocess
import urllib.request

CHECKS = ("Restore database", "Restore and verify Storage objects",
          "Verify encrypted artifact checksum before upload")
SCRIPTS = ("ops/run-private-restore.py", "ops/restore-local-default-privileges.sql",
    "ops/restore-verify.sql", "ops/backup-inventory.sql", "ops/compare-inventory.mjs",
    "ops/backup-inventory-contract.mjs", "ops/inventory-from-copy-dump.mjs",
    "ops/restore-storage.mjs", "ops/restore-storage-target.mjs",
    "ops/storage-backup-path.mjs", "ops/unpack-backup-drill.py", "ops/backup-storage.mjs",
    "ops/backup-migration-manifest.sql")
WORKFLOW = ".github/workflows/backup-restore-drill.yml"


def run_body(text, step):
    block = text.split("- name: " + step + "\n", 1)[1].split("\n      - ", 1)[0]
    return block.split("        run: |\n", 1)[1].strip()


def validate(run, jobs, repo):
    if (run.get("head_branch") != "main" or run.get("path") != WORKFLOW or
        run.get("event") != "workflow_dispatch" or run.get("status") != "completed" or
        run.get("repository", {}).get("full_name") != repo or
        run.get("head_repository", {}).get("id") != run.get("repository", {}).get("id")):
        raise ValueError("Prior restore run identity is invalid")
    if len(jobs) != 1:
        raise ValueError("Prior restore job evidence is ambiguous")
    steps = {s["name"]: s.get("conclusion") for s in jobs[0].get("steps", [])}
    if any(steps.get(name) != "success" for name in CHECKS):
        raise ValueError("Prior database, Storage or checksum verification did not pass")
    failed = [name for name, conclusion in steps.items() if conclusion == "failure"]
    if failed and failed != ["Retain and read back encrypted backup in existing private Storage"]:
        raise ValueError("Prior failure is outside private retention")


def main():
    prior = os.environ.get("QG_PRIOR_RESTORE_RUN_ID", "")
    if not prior:
        return
    if not re.fullmatch(r"[1-9][0-9]*", prior):
        raise SystemExit("::error::Invalid prior restore run id")
    repo = os.environ["GITHUB_REPOSITORY"]
    if repo != "chatchairins-source/QueuGo":
        raise SystemExit("::error::Unexpected restore repository")
    def api(path):
        request = urllib.request.Request("https://api.github.com/repos/" + repo + path,
            headers={"Authorization": "Bearer " + os.environ["GH_TOKEN"],
                     "Accept": "application/vnd.github+json"})
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    try:
        run = api("/actions/runs/" + prior)
        validate(run, api("/actions/runs/" + prior + "/jobs?per_page=100")["jobs"], repo)
        head = run["head_sha"]
        if not re.fullmatch(r"[0-9a-f]{40}", head):
            raise ValueError("Invalid source identity")
        subprocess.run(["git", "fetch", "--no-tags", "--depth=1", "origin", head],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        def source(ref, path):
            return subprocess.check_output(["git", "show", ref + ":" + path], stderr=subprocess.DEVNULL)
        for path in SCRIPTS:
            if source(head, path) != source("HEAD", path):
                raise ValueError("Restore implementation changed")
        before, after = source(head, WORKFLOW).decode(), source("HEAD", WORKFLOW).decode()
        for step in ("Start clean local Supabase", "Restore database", "Restore and verify Storage objects"):
            if run_body(before, step) != run_body(after, step):
                raise ValueError("Restore workflow commands changed")
    except Exception:
        raise SystemExit("::error::Prior restore evidence is incomplete or restore source changed; no checks skipped") from None
    with open(os.environ["GITHUB_ENV"], "a") as output:
        output.write("QG_REUSED_RESTORE_RUN_ID=" + prior + "\n")
    print("Reusing passed database and Storage restore checks from run " + prior +
          "; unchanged restore source verified. New snapshot restore is not claimed.")


if __name__ == "__main__":
    main()
