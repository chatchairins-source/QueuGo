"""Keep restore errors private while reporting a fixed stage and SQLSTATE."""
import re
import subprocess
import sys
import tempfile


def diagnostic(stderr):
    # Application checks have fixed, non-sensitive messages. Never echo the
    # database's detail/context, identifiers, SQL text or row contents.
    checks = {
        "Restore missing required tables:": "required_tables",
        "Restore missing cash checkout RPC": "cash_checkout",
        "Restore missing photo completion RPC": "photo_completion",
        "Restore invalid photo completion RPC permissions": "photo_completion_acl",
        "Restore missing push enqueue trigger function": "push_enqueue",
        "Restore missing UGC report RPC": "ugc_report",
        "Restore missing private chat moderation helper": "private_moderation",
        "Restore exposed deprecated public chat moderation helper": "public_moderation_exposed",
        "Restore missing UGC moderation evidence snapshot column": "moderation_snapshot",
        "Restore missing unified notification push trigger": "notification_trigger",
        "Restore lost RLS on a required table": "required_rls",
        "Restore created orphan customer orders": "orphan_orders",
    }
    if re.search(r"psql:ops/restore-verify\.sql:[0-9]+: ERROR:", stderr):
        for message, check in checks.items():
            if message in stderr:
                return "Isolated restore verification failed: check=" + check
    stages = {name + ".sql": name for name in ("roles", "schema", "data", "history-schema", "history-data")}
    match = re.search(r"psql:restore-lab/([a-z-]+\.sql):[0-9]+: (?:ERROR|FATAL):\s+([0-9A-Z]{5})(?:\s|$)", stderr)
    if match and match[1] in stages:
        return "Isolated database restore failed: stage=" + stages[match[1]] + " sqlstate=" + match[2]
    return "Isolated database restore failed: stage=connection-or-client sqlstate=unavailable"


def main(args):
    # This helper is only for the disposable local restore, never Production.
    expected = "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres"
    if len(args) < 3 or args[:2] != ["psql", "--dbname"] or args[2] != expected:
        print("::error::Private restore requires the isolated local database")
        return 1
    if "--single-transaction" not in args or "ON_ERROR_STOP=1" not in args:
        print("::error::Private restore requires atomic fail-closed execution")
        return 1
    with tempfile.TemporaryFile(mode="w+b") as errors:
        try:
            verifying = "ops/restore-verify.sql" in args
            verbosity = "default" if verifying else "sqlstate"
            result = subprocess.run(args + ["--variable", "VERBOSITY=" + verbosity], stdout=subprocess.DEVNULL, stderr=errors, check=False)
        except OSError:
            print("::error::Isolated database restore client unavailable")
            return 1
        if result.returncode:
            errors.seek(0)
            print("::error::" + diagnostic(errors.read().decode("utf-8", errors="replace")))
            return 1
    print("Isolated database restore transaction completed")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
