"""Normalize the existing backup credential for the verified Production session pooler."""
import os
import sys
from urllib.parse import parse_qs, quote, unquote, urlsplit

PROJECT = "pkypiqhlrmzocysgeqew"
HOST = "aws-0-ap-southeast-2.pooler.supabase.com"


def normalize(value):
    value = value.strip()
    if not value:
        raise ValueError("Missing database connection credential")
    if value.startswith(("postgresql://", "postgres://")):
        parsed = urlsplit(value)
        direct = parsed.hostname == "db." + PROJECT + ".supabase.co" and parsed.username == "postgres"
        pooled = parsed.hostname == HOST and parsed.username == "postgres." + PROJECT
        if not (direct or pooled) or parsed.path != "/postgres" or parsed.fragment:
            raise ValueError("Database URI must identify the existing Production project")
        if parsed.port not in (None, 5432, 6543):
            raise ValueError("Unexpected database port")
        if parsed.query and any(k != "sslmode" for k in parse_qs(parsed.query)):
            raise ValueError("Unexpected database URI options")
        password = unquote(parsed.password or "")
    else:
        if "://" in value or any(c in value for c in ("\n", "\r", "\x00")):
            raise ValueError("Malformed database credential")
        password = value
    if not password or "[YOUR" in password.upper():
        raise ValueError("Database password is missing or still a placeholder")
    return "postgresql://postgres." + PROJECT + ":" + quote(password, safe="") + "@" + HOST + ":5432/postgres?sslmode=require"


if __name__ == "__main__":
    try:
        uri = normalize(os.environ.get("QG_SUPABASE_DB_URL", ""))
        destination = os.environ["GITHUB_ENV"]
        print("::add-mask::" + uri)
        with open(destination, "a") as output:
            output.write("QG_SUPABASE_DB_URL=" + uri + "\n")
        print("Production backup session-pooler credential format verified")
    except (ValueError, KeyError):
        print("::error::Backup database credential format is invalid; use the Production URI or its database password", file=sys.stderr)
        sys.exit(1)
