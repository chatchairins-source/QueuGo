#!/usr/bin/env python3
"""Private catalog-only baseline and diff. No database mutation, no CI."""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import sys
import psycopg

ROOT = Path(__file__).resolve().parents[2]
SQL = Path(__file__).with_name("finance-dispatch-catalog-digests.sql").read_text()
REQUIRED_KINDS = {"rls", "privileges", "functions", "triggers", "columns", "constraints", "indexes"}
KINDS = REQUIRED_KINDS | {"views", "sequences"}
SERVICES = {
    "production": ("queuego_production_readonly", "db.pkypiqhlrmzocysgeqew.supabase.co"),
    "testing": ("queuego_testing_readonly", "db.ddauuodnxnclabevwmgu.supabase.co"),
    "restored": ("queuego_staging_restore", None),
}

def require(ok):
    if not ok:
        raise RuntimeError("private baseline invariant failed")

def directory(value):
    require(not os.environ.get("CI") and not os.environ.get("GITHUB_ACTIONS"))
    path = Path(value).expanduser().resolve(strict=True)
    info = path.stat()
    require(path.is_dir() and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700)
    require(not path.is_relative_to(ROOT) and not ROOT.is_relative_to(path))
    return path

def capture(target):
    service, host = SERVICES[target]
    kwargs = {"options": "-c default_transaction_read_only=on -c search_path=pg_catalog"}
    if host:
        kwargs["sslmode"] = "verify-full"
    with psycopg.connect("service="+service, **kwargs) as conn:
        if host:
            require(conn.info.host == host)
        else:
            require(conn.info.host.startswith("/") and re.fullmatch(r"queuego_restore_[a-z0-9_]+", conn.info.dbname))
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            cur.execute("SHOW transaction_read_only")
            require(cur.fetchone()[0] == "on")
            cur.execute(SQL)
            rows = cur.fetchall()
    result = {}
    for kind, key, digest in rows:
        require(kind in KINDS and re.fullmatch(r"[a-f0-9]{64}", key) and re.fullmatch(r"[a-f0-9]{64}", digest))
        identity = kind+":"+key
        require(identity not in result)
        result[identity] = digest
    require(result and all(any(key.startswith(k+":") for key in result) for k in REQUIRED_KINDS))
    return result

def write(path, payload):
    with path.open("x") as stream:
        json.dump(payload, stream, sort_keys=True, indent=2)

def main():
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("--private-dir", required=True)
    p.add_argument("--target", choices=("testing","restored"), required=True)
    p.add_argument("--label", required=True)
    a = p.parse_args()
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", a.label))
    root = directory(a.private_dir)
    production, candidate = capture("production"), capture(a.target)
    diff = {"production_only": sorted(production.keys()-candidate.keys()),
            "candidate_only": sorted(candidate.keys()-production.keys()),
            "changed": sorted(k for k in production.keys() & candidate.keys() if production[k] != candidate[k])}
    write(root/(a.label+"-production-digests.json"), production)
    write(root/(a.label+"-"+a.target+"-digests.json"), candidate)
    write(root/(a.label+"-diff.json"), diff)
    print("Private catalog baseline and diff written. No SQL definitions exported.")
    if any(diff.values()):
        sys.exit(2)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Private catalog comparison failed; no database details logged.", file=sys.stderr)
        sys.exit(1)
