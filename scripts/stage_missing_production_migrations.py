#!/usr/bin/env python3
"""Stage missing historical Production migration SQL for manual review ONLY.

Accept a PRIVATE, operator-exported JSON file:
  {"migrations":[{"version":"YYYYMMDDHHMMSS","name":"safe_name",
                  "statements":["exact executed SQL text"]}, ...]}
The source of truth is supabase_migrations.schema_migrations, not guessed SQL.
SQL may contain secrets. Never place the export or staging folder in a Git repo.
Never run staged SQL, mutate Production, or mark migrations as applied.
Verify private history against an independent SQL-body digest manifest before staging.
All SQL comparisons are byte-exact UTF-8 SHA-256 (no normalization).
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from verify_migration_sql_digests import parse_manifest

VERSION = re.compile(r"[0-9]{14}\Z")
NAME = re.compile(r"[a-z][a-z0-9_]*\Z")
FILE = re.compile(r"([0-9]{14})_([a-z][a-z0-9_]*)\.sql\Z")


def sha(value):
    return hashlib.sha256(value).hexdigest()


def check_history(history):
    if not isinstance(history, dict) or not isinstance(history.get("migrations"), list):
        raise ValueError("history must contain a migrations array")
    if not history["migrations"]:
        raise ValueError("refuse empty/incomplete history export")
    result = {}
    for row in history["migrations"]:
        if not isinstance(row, dict):
            raise ValueError("invalid history row")
        ver, name, statements = row.get("version"), row.get("name"), row.get("statements")
        if not isinstance(ver, str) or not VERSION.fullmatch(ver):
            raise ValueError("invalid history version")
        if not isinstance(name, str) or not NAME.fullmatch(name):
            raise ValueError("unsafe migration name for version " + ver)
        if ver in result:
            raise ValueError("duplicate Production version " + ver)
        if not isinstance(statements, list) or len(statements) != 1:
            raise ValueError("expected one exact stored SQL body for version " + ver)
        if not isinstance(statements[0], str) or not statements[0].strip():
            raise ValueError("missing SQL body for version " + ver)
        result[ver] = (name, statements[0].encode("utf-8"))
    return result


def load_private_history(path, repo_root):
    # The source SQL may contain secrets or customer data. Never accept a
    # committed/in-repo export even if it was linked through a different path.
    if path.is_symlink() or not path.is_file():
        raise ValueError("private Production SQL export must be a regular file, not a symlink")
    private = path.resolve(strict=True)
    if private.is_relative_to(repo_root.resolve()):
        raise ValueError("private Production SQL export MUST be outside Git repository")
    if os.name == "posix" and (private.stat().st_mode & 0o077):
        raise ValueError("private Production SQL export must be chmod 600")
    return json.loads(private.read_text(encoding="utf-8"))


def stage(history, source, output, repo_root, expected_count, digest_manifest):
    # Check the requested paths before resolve() removes symlink identity.
    if source.is_symlink() or not source.is_dir():
        raise ValueError("source migration directory missing or unsafe")
    if output.is_symlink():
        raise ValueError("private staging path must not be a symlink")
    source, output, repo_root = source.resolve(), output.resolve(), repo_root.resolve()
    if output.is_relative_to(repo_root):
        raise ValueError("PRIVATE SQL staging must be OUTSIDE the repository")
    if output.exists():
        raise ValueError("staging path already exists; never overwrite")
    records = check_history(history)
    if not isinstance(expected_count, int) or expected_count <= 0 or len(records) != expected_count:
        raise ValueError("history row count differs from independently checked Production count")
    expected_digests = parse_manifest(digest_manifest)
    history_digests = {version: sha(body) for version, (_, body) in records.items()}
    if history_digests != expected_digests:
        raise ValueError("private history differs from the independent Production digest manifest")
    actual = {}
    for file in sorted(source.glob("*.sql")):
        if not file.is_file() or file.is_symlink():
            raise ValueError("unsafe source migration file")
        match = FILE.fullmatch(file.name)
        if match is None:
            raise ValueError("unversioned or invalid source migration filename")
        ver, name = match.groups()
        if ver in actual:
            raise ValueError("duplicate source version " + ver)
        actual[ver] = (name, sha(file.read_bytes()))
    matched, different = [], []
    for ver in sorted(set(records) & set(actual)):
        name, body = records[ver]
        old_name, old_hash = actual[ver]
        if old_name == name and old_hash == sha(body):
            matched.append(ver)
        else:
            different.append(ver)
    absent = sorted(set(records) - set(actual))
    uninstalled = sorted(set(actual) - set(records))
    # Cross-version exact-byte matches are provenance hints, never parity.
    # Keep every candidate in ambiguous groups; do not guess a version mapping.
    production_by_digest = {}
    for ver in absent:
        production_by_digest.setdefault(history_digests[ver], []).append(ver)
    cross_version_candidates = [
        {"source_version": ver, "sha256": actual[ver][1],
         "production_versions": production_by_digest[actual[ver][1]]}
        for ver in uninstalled if actual[ver][1] in production_by_digest
    ]
    # Deliberately stage *only* Production-history SQL absent from the source.
    # A mismatch is never overwritten or assumed equivalent.
    previous_umask = os.umask(0o077)
    try:
        output.mkdir(parents=True, mode=0o700)
        for ver in absent:
            name, body = records[ver]
            target = output / (ver + "_" + name + ".sql")
            with target.open("xb") as dest:
                dest.write(body)
        summary = {
            "scope": "review-only; no SQL execution, Production write or migration history update",
            "production_versions": len(records),
            "source_versions": len(actual),
            "matching_exact_bytes": len(matched),
            "production_only_staged": len(absent),
            "source_only_unapplied_or_different": uninstalled,
            "same_version_name_or_digest_conflicts": different,
            "cross_version_exact_digest_candidates_review_only": cross_version_candidates,
            "cross_version_source_candidate_count": len(cross_version_candidates),
            "production_only_files": [
                {"file": ver + "_" + records[ver][0] + ".sql",
                 "sha256": sha(records[ver][1])} for ver in absent
            ],
            "ready_for_deployment": False,
        }
        with (output / "REVIEW_ONLY_MANIFEST.json").open("x", encoding="utf-8") as manifest:
            json.dump(summary, manifest, indent=2, ensure_ascii=False)
            manifest.write("\n")
    finally:
        os.umask(previous_umask)
    return summary


def self_test():
    with tempfile.TemporaryDirectory() as root:
        base = Path(root)
        repo = base / "repo"
        source = repo / "supabase" / "migrations"
        source.mkdir(parents=True)
        existing = source / "20260101000000_existing.sql"
        existing.write_bytes(b"select 1;\n")
        (source / "20260101000002_future.sql").write_bytes(b"select 3;\n")
        data = {"migrations": [
            {"version": "20260101000000", "name": "existing", "statements": ["select 1;\n"]},
            {"version": "20260101000001", "name": "missing", "statements": ["select 2;\n"]},
        ]}
        digests = {"migrations": [
            {"version": "20260101000000", "sha256": sha(b"select 1;\n")},
            {"version": "20260101000001", "sha256": sha(b"select 2;\n")},
        ]}
        first, second = data["migrations"]
        changed_sql = {**second, "statements": ["select changed;\n"]}
        changed_version = {**first, "version": "20260101000003"}
        for i, rows in enumerate([[first, changed_sql], [changed_version, second]]):
            rejected = base / ("digest-conflict-" + str(i))
            try:
                stage({"migrations": rows}, source, rejected, repo, 2, digests)
            except ValueError as error:
                assert "independent Production digest manifest" in str(error)
            else:
                raise AssertionError("same-count history with different SQL or versions was accepted")
            assert not rejected.exists()
        # Reject linked input directories and dangling staging links before
        # creating any output, even when the resolved paths are outside Git.
        source_link = base / "linked_source"
        source_link.symlink_to(source, target_is_directory=True)
        rejected_output = base / "linked_source_staging"
        try:
            stage(data, source_link, rejected_output, repo, 2, digests)
        except ValueError as error:
            assert "source migration directory missing or unsafe" in str(error)
        else:
            raise AssertionError("linked source directory was accepted")
        assert not rejected_output.exists()
        dangling_target = base / "unexpected_staging"
        output_link = base / "linked_output"
        output_link.symlink_to(dangling_target, target_is_directory=True)
        try:
            stage(data, source, output_link, repo, 2, digests)
        except ValueError as error:
            assert "staging path must not be a symlink" in str(error)
        else:
            raise AssertionError("linked staging path was accepted")
        assert not dangling_target.exists() and output_link.is_symlink()

        private = base / "staging"
        result = stage(data, source, private, repo, 2, digests)
        assert result["production_versions"] == 2
        assert result["matching_exact_bytes"] == 1
        assert result["production_only_staged"] == 1
        assert result["source_only_unapplied_or_different"] == ["20260101000002"]
        assert (private / "20260101000001_missing.sql").read_bytes() == b"select 2;\n"
        assert existing.read_bytes() == b"select 1;\n"
        assert not (private / "20260101000000_existing.sql").exists()
        assert result["ready_for_deployment"] is False
        assert result["cross_version_exact_digest_candidates_review_only"] == []
        # Two Production versions with identical bytes must both be retained
        # as candidates, without changing strict missing/extra classification.
        alias_data = {"migrations": data["migrations"] + [
            {"version": "20260101000003", "name": "alias_a", "statements": ["select 3;\n"]},
            {"version": "20260101000004", "name": "alias_b", "statements": ["select 3;\n"]},
        ]}
        alias_digests = {"migrations": digests["migrations"] + [
            {"version": ver, "sha256": sha(b"select 3;\n")}
            for ver in ["20260101000003", "20260101000004"]
        ]}
        aliases = stage(alias_data, source, base / "aliases", repo, 4, alias_digests)
        assert aliases["cross_version_exact_digest_candidates_review_only"] == [{
            "source_version": "20260101000002", "sha256": sha(b"select 3;\n"),
            "production_versions": ["20260101000003", "20260101000004"],
        }]
        assert aliases["cross_version_source_candidate_count"] == 1
        assert aliases["source_only_unapplied_or_different"] == ["20260101000002"]
        assert aliases["production_only_staged"] == 3
        assert aliases["matching_exact_bytes"] == 1
        assert aliases["ready_for_deployment"] is False
        manifest = (private / "REVIEW_ONLY_MANIFEST.json").read_text()
        assert "select 2" not in manifest, "manifest must not embed SQL"
        if os.name == "posix":
            assert private.stat().st_mode & 0o077 == 0, "private directory permission"
        synthetic_export = base / "synthetic_export.json"
        synthetic_export.write_text(json.dumps(data), encoding="utf-8")
        if os.name == "posix":
            synthetic_export.chmod(0o600)
        assert load_private_history(synthetic_export, repo) == data
        # Exercise the actual CLI: missing Production versions alone must
        # report review required, even after their SQL has been staged.
        cli_source = base / "cli_source"
        cli_source.mkdir()
        (cli_source / existing.name).write_bytes(existing.read_bytes())
        cli_manifest = base / "cli_digests.json"
        cli_manifest.write_text(json.dumps(digests), encoding="utf-8")
        cli_args = [sys.executable, str(Path(__file__).resolve()),
                    "--history", str(synthetic_export),
                    "--digest-manifest", str(cli_manifest),
                    "--source", str(cli_source), "--expected-count", "2"]
        cli_output = base / "cli_missing"
        missing_run = subprocess.run(cli_args + ["--output", str(cli_output)],
                                     capture_output=True, text=True)
        assert missing_run.returncode == 1, "Production-only version must require review"
        assert "REVIEW REQUIRED" in missing_run.stderr
        assert json.loads(missing_run.stdout)["production_only_staged"] == 1
        assert (cli_output / "20260101000001_missing.sql").read_bytes() == b"select 2;\n"
        (cli_source / "20260101000001_missing.sql").write_bytes(b"select 2;\n")
        complete_run = subprocess.run(cli_args + ["--output", str(base / "cli_complete")],
                                      capture_output=True, text=True)
        assert complete_run.returncode == 0, "exact parity should not require reconciliation"
        assert json.loads(complete_run.stdout)["ready_for_deployment"] is False
        in_repo_export = repo / "accidental_production_export.json"
        in_repo_export.write_text(json.dumps(data), encoding="utf-8")
        if os.name == "posix":
            in_repo_export.chmod(0o600)
        try:
            load_private_history(in_repo_export, repo)
        except ValueError:
            pass
        else:
            raise AssertionError("in-repo Production export was accepted")
        linked_export = base / "export_symlink.json"
        linked_export.symlink_to(in_repo_export)
        try:
            load_private_history(linked_export, repo)
        except ValueError:
            pass
        else:
            raise AssertionError("linked Production export was accepted")
        if os.name == "posix":
            synthetic_export.chmod(0o644)
            try:
                load_private_history(synthetic_export, repo)
            except ValueError:
                pass
            else:
                raise AssertionError("world-readable Production export was accepted")
            synthetic_export.chmod(0o600)
        # An incomplete but otherwise valid ledger export must fail closed.
        try:
            stage({"migrations": data["migrations"][:1]}, source, base / "partial", repo, 2, digests)
        except ValueError:
            pass
        else:
            raise AssertionError("partial Production history export was accepted")
        for tampered in [
            {"migrations": data["migrations"] * 2},
            {"migrations": [{"version": "20260101000004", "name": "../bad", "statements": ["x"]}]},
            {"migrations": [{"version": "20260101000004", "name": "test", "statements": []}]},
            {"migrations": []},
        ]:
            try:
                stage(tampered, source, base / ("blocked" + str(len(tampered["migrations"]))), repo, 2, digests)
            except ValueError:
                pass
            else:
                raise AssertionError("malformed history was accepted")
        try:
            stage(data, source, repo / "unsafe", repo, 2, digests)
        except ValueError:
            pass
        else:
            raise AssertionError("SQL staging inside repo was allowed")
        try:
            stage(data, source, private, repo, 2, digests)
        except ValueError:
            pass
        else:
            raise AssertionError("existing staging folder was overwritten")
        existing.write_bytes(b"select changed;\n")
        mismatch = stage(data, source, base / "different", repo, 2, digests)
        assert mismatch["same_version_name_or_digest_conflicts"] == ["20260101000000"]
        assert mismatch["matching_exact_bytes"] == 0
    print("PASS: private review-only migration reconstruction, exact bytes, no overwrites, negative tests")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--history", type=Path)
    p.add_argument("--digest-manifest", type=Path, help="independent Production SQL-body SHA-256 manifest")
    p.add_argument("--source", type=Path, default=Path("supabase/migrations"))
    p.add_argument("--output", type=Path)
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--expected-count", type=int, help="independently verified live Production ledger count")
    args = p.parse_args()
    if args.self_test:
        self_test()
        return
    if None in (args.history, args.digest_manifest, args.output, args.expected_count):
        p.error("--history, --digest-manifest, --output and --expected-count required unless --self-test")
    repo = Path(__file__).resolve().parents[1]
    history = load_private_history(args.history, repo)
    digest_manifest = json.loads(args.digest_manifest.read_text(encoding="utf-8"))
    report = stage(history, args.source, args.output, repo, args.expected_count, digest_manifest)
    # Output counts only: never emit SQL, credentials, or paths into CI logs.
    print(json.dumps({
        k: v for k, v in report.items()
        if k in ("production_versions", "source_versions", "matching_exact_bytes",
                 "production_only_staged", "cross_version_source_candidate_count",
                 "ready_for_deployment")
    }))
    if (report["production_only_staged"] or report["source_only_unapplied_or_different"]
            or report["same_version_name_or_digest_conflicts"]):
        raise SystemExit("REVIEW REQUIRED: history/source migration parity is not established")


if __name__ == "__main__":
    main()
