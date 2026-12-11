#!/usr/bin/env python3
"""Run only on an isolated, owner-controlled private machine, never CI."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

import psycopg

ROOT = Path(__file__).resolve().parents[2]
SOURCE = "service=queuego_production_readonly"
TARGET = "service=queuego_staging_restore"
PRODUCTION_HOST = "db.pkypiqhlrmzocysgeqew.supabase.co"
INVENTORY = (ROOT / "ops/backup-inventory.sql").read_text()
READONLY = "-c default_transaction_read_only=on -c row_security=off"

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def private_dir(path):
    require(not os.environ.get("CI") and not os.environ.get("GITHUB_ACTIONS"), "CI forbidden")
    p = Path(path).expanduser().resolve(strict=True)
    s = p.stat()
    require(p.is_dir() and s.st_uid == os.getuid() and stat.S_IMODE(s.st_mode) == 0o700,
            "Private directory must be owner-only mode 0700")
    require(not p.is_relative_to(ROOT) and not ROOT.is_relative_to(p), "Private storage must be outside checkout")
    return p

def fsync_path(path):
    # Flush both regular files and directory entries on the private POSIX disk.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def publish_backup(tmp, target):
    require(not target.exists() and not target.is_symlink(), "Backup label already exists")
    require({p.name for p in tmp.iterdir()} == {"database.dump.age", "inventory.json.age"},
            "Incomplete encrypted backup set")
    for file in tmp.iterdir():
        require(file.is_file() and not file.is_symlink() and file.stat().st_size > 0,
                "Invalid encrypted backup file")
        fsync_path(file)
    fsync_path(tmp)
    # Both directories are on the same private filesystem. A single rename
    # exposes the complete pair; a competing nonempty label cannot be replaced.
    tmp.rename(target)
    fsync_path(target.parent)

def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def run(args, **kwargs):
    return subprocess.run(args, check=True, stderr=subprocess.DEVNULL, **kwargs)

def stream(left, right, output=None, env=None):
    with subprocess.Popen(left, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env) as a:
        try:
            with subprocess.Popen(right, stdin=a.stdout, stdout=output or subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL, env=env) as b:
                a.stdout.close()
                bcode = b.wait()
            acode = a.wait()
        finally:
            if a.poll() is None:
                a.kill()
                a.wait()
        require(acode == 0 and bcode == 0, "Encrypted pipeline failed")

def inventory(conn):
    with conn.cursor() as cur:
        cur.execute(INVENTORY)
        result = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM public.pos_inventory_reservations")
        generic_stock_reservations = cur.fetchone()[0]
    require(isinstance(result, dict) and result and all(type(v) is int and v >= 0 for v in result.values()),
            "Inventory is missing required counts")
    require(type(generic_stock_reservations) is int and generic_stock_reservations >= 0,
            "Inventory is missing the generic stock reservation count")
    return {**result, "public.pos_inventory_reservations": generic_stock_reservations}

def pinned_backup_parameters(info):
    require(info.host == PRODUCTION_HOST, "Production direct host identity mismatch")
    port = str(info.port)
    require(port.isascii() and port.isdigit() and 0 < int(port) <= 65535,
            "Require a single verified Production port")
    require(info.dbname and info.user, "Require verified database and user")
    endpoint = dict(host=info.host, port=port, dbname=info.dbname, user=info.user,
                    sslmode="verify-full", options=READONLY)
    # Preserve private certificate/passfile paths from the verified connection,
    # but never copy a password, service alias, hostaddr override, or raw options.
    params = info.get_parameters()
    for name in ("passfile", "sslrootcert", "sslcert", "sslkey", "sslcrl", "sslcrldir"):
        if params.get(name):
            endpoint[name] = params[name]
    return endpoint

def backup_child_env(environ):
    # pg_dump must not resolve a different service or inherit libpq overrides.
    # The owner uses a private passfile; do not propagate PGPASSWORD.
    return {k: v for k, v in environ.items() if not k.startswith("PG")}

def backup(args, private):
    require(re.fullmatch(r"age1[0-9a-z]+", args.recipient), "Require an age public recipient")
    target = private / args.label
    require(not target.exists(), "Backup label already exists")
    with tempfile.TemporaryDirectory(prefix=".backup-", dir=private) as temp:
        tmp = Path(temp)
        encrypted = tmp / "database.dump.age"
        with psycopg.connect(SOURCE, options=READONLY, sslmode="verify-full") as conn:
            require(conn.info.host == PRODUCTION_HOST, "Production direct host identity mismatch")
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                cur.execute("SHOW transaction_read_only")
                require(cur.fetchone()[0] == "on", "Source not read-only")
                cur.execute("SELECT pg_export_snapshot()")
                snapshot = cur.fetchone()[0]
            counts = inventory(conn)
            endpoint = pinned_backup_parameters(conn.info)
            # A private PGPASSFILE used by the parent is pinned into the child
            # DSN if libpq omits it from the non-default parameter list.
            if not endpoint.get("passfile") and os.environ.get("PGPASSFILE"):
                endpoint["passfile"] = os.environ["PGPASSFILE"]
            dump_dsn = psycopg.conninfo.make_conninfo(**endpoint)
            env = backup_child_env(os.environ)
            with encrypted.open("xb") as out:
                stream(["pg_dump", "--dbname="+dump_dsn, "--format=custom",
                        "--snapshot="+snapshot, "--no-password"],
                       ["age", "-r", args.recipient], output=out, env=env)
        require(encrypted.stat().st_size > 0, "Empty encrypted backup")
        manifest = json.dumps({"format": 1, "encrypted_dump_sha256": sha(encrypted),
                               "counts": counts}, sort_keys=True).encode()
        with (tmp / "inventory.json.age").open("xb") as out:
            run(["age", "-r", args.recipient], input=manifest, stdout=out)
        publish_backup(tmp, target)
    print("Encrypted backup and snapshot-bound inventory created in private storage.")

def restore(args, private):
    source = private / args.label
    source_info = source.lstat()
    require(source.parent == private and stat.S_ISDIR(source_info.st_mode), "Invalid backup directory")
    require(stat.S_IMODE(source_info.st_mode) == 0o700 and source_info.st_uid == os.getuid(),
            "Backup directory must remain private")
    for name in ("database.dump.age", "inventory.json.age"):
        file = source / name
        require(file.is_file() and not file.is_symlink() and file.stat().st_uid == os.getuid() and
                stat.S_IMODE(file.stat().st_mode) & 0o077 == 0, "Backup file must remain private")
    result_path = source / "restore-counts.json"
    require(not result_path.exists() and not result_path.is_symlink(), "Restore report already exists; use a fresh drill")
    ident = Path(args.identity).expanduser().resolve(strict=True)
    require(ident.is_file() and ident.stat().st_uid == os.getuid() and
            stat.S_IMODE(ident.stat().st_mode) & 0o077 == 0, "age identity must be owner-only")
    require(not ident.is_relative_to(ROOT), "Never store age identity in checkout")
    manifest = json.loads(run(["age", "-d", "-i", str(ident), str(source / "inventory.json.age")],
                              stdout=subprocess.PIPE).stdout)
    encrypted = source / "database.dump.age"
    require(manifest["format"] == 1 and sha(encrypted) == manifest["encrypted_dump_sha256"], "Backup digest mismatch")
    require(args.confirm_isolated == "OFFLINE-DISPOSABLE-STAGING", "Explicit offline staging confirmation required")
    with psycopg.connect(TARGET, autocommit=True) as conn:
        require(conn.info.host.startswith("/") and
                re.fullmatch(r"queuego_restore_[a-z0-9_]+", conn.info.dbname),
                "Restore requires a local Unix socket and disposable staging database name")
        with conn.cursor() as cur:
            cur.execute("SELECT inet_server_addr() IS NULL, current_database(), current_setting('shared_preload_libraries')")
            local, name, preload = cur.fetchone()
            require(local and name == conn.info.dbname and "pg_cron" not in preload.lower(), "Staging is not isolated from cron")
            cur.execute("""SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                           WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
                           AND c.relkind IN ('r','p','v','m','S','f')""")
            require(cur.fetchone()[0] == 0, "Staging database is not empty")
        # Pin the restore to the exact socket, port, database and user validated
        # above. Never resolve the mutable service alias again for pg_restore.
        # Authentication uses the owner's local pgpass; no password in argv.
        params = conn.info.get_parameters()
        endpoint = dict(host=conn.info.host, port=str(conn.info.port),
                        dbname=conn.info.dbname, user=conn.info.user)
        require("," not in endpoint["host"] and "," not in endpoint["port"],
                "Restore requires a single local endpoint")
        if params.get("passfile"):
            endpoint["passfile"] = params["passfile"]
        restore_dsn = psycopg.conninfo.make_conninfo(**endpoint)
        # Remove inherited libpq overrides, especially PGSERVICE/PGHOSTADDR.
        restore_env = {k: v for k, v in os.environ.items()
                       if not k.startswith("PG") or k == "PGPASSFILE"}
        # No --clean, --create, or --disable-triggers. Preserve grants.
        stream(["age", "-d", "-i", str(ident), str(encrypted)],
               ["pg_restore", "--dbname="+restore_dsn, "--no-password", "--exit-on-error",
                "--single-transaction", "--no-owner"], env=restore_env)
        # Compare on the original validated connection, not another service lookup.
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                cur.execute("SET LOCAL row_security = off")
            restored = inventory(conn)
    expected = manifest["counts"]
    report = {"expected": expected, "restored": restored,
              "equal": restored == expected, "encrypted_dump_sha256": manifest["encrypted_dump_sha256"]}
    # Private local file only; never display counts in console or CI.
    with result_path.open("x") as out:
        json.dump(report, out, sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    fsync_path(source)
    require(report["equal"], "Row inventory mismatch; inspect private report")
    print("Private restore count comparison matched.")

def main():
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("--private-dir", required=True)
    p.add_argument("--label", required=True)
    sub = p.add_subparsers(dest="command", required=True)
    b = sub.add_parser("backup")
    b.add_argument("--recipient", required=True)
    r = sub.add_parser("restore")
    r.add_argument("--identity", required=True)
    r.add_argument("--confirm-isolated", required=True)
    args = p.parse_args()
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", args.label), "Invalid backup label")
    private = private_dir(args.private_dir)
    if args.command == "backup":
        backup(args, private)
    else:
        restore(args, private)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Database errors can embed data/credentials. Do not log them.
        print("Private backup/restore failed; inspect locally without exporting database details.", file=sys.stderr)
        sys.exit(1)
