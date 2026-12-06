#!/usr/bin/env python3
"""Stage the verified Merchant reader from an isolated restore for private review."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


EXPECTED_SHA256 = 'a40b9b02a6309c6b58203064edd25ac1ca536ba60f4bc13eb0abc4b681fe25f7'
REPOSITORY = Path(__file__).resolve().parents[1]
CATALOG_QUERY = """
SELECT pg_catalog.encode(
  pg_catalog.convert_to(pg_catalog.pg_get_functiondef(p.oid), 'UTF8'), 'hex')
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname='get_my_shop_orders'
  AND p.pronargs=0 AND p.prokind='f';
"""


def read_definition(port, database, username):
    if not 1 <= port <= 65535 or any(
        not re.fullmatch(r'[a-zA-Z0-9_]+', item) for item in (database, username)
    ):
        raise ValueError('Use a local database name, role and port')
    env = {name: os.environ[name] for name in ('PATH', 'HOME', 'PGPASSWORD', 'PGPASSFILE')
           if name in os.environ}
    env['PGOPTIONS'] = '-c default_transaction_read_only=on -c statement_timeout=10000'
    result = subprocess.run(
        ['psql', '-X', '-A', '-t', '-w', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
         '-p', str(port), '-U', username, '-d', database, '-c', CATALOG_QUERY],
        env=env, capture_output=True, timeout=20, check=False,
    )
    if result.returncode:
        raise ValueError('Could not read the function catalog on the local restore')
    rows = result.stdout.splitlines()
    if len(rows) != 1 or not re.fullmatch(rb'(?:[0-9a-f]{2})+', rows[0]):
        raise ValueError('Expected exactly one original public reader on the local restore')
    return bytes.fromhex(rows[0].decode('ascii'))


def stage_definition(definition, output, expected_digest, repository=REPOSITORY):
    digest = hashlib.sha256(definition).hexdigest()
    if digest != expected_digest:
        raise ValueError('Restored Merchant reader SHA-256 does not match the recorded original')
    directory = output.resolve(strict=True)
    if not directory.is_dir() or directory.is_relative_to(repository.resolve()):
        raise ValueError('Choose an existing private staging directory outside the repository')
    if directory.stat().st_mode & 0o077:
        raise ValueError('The staging directory must have mode 0700')
    filename = directory / 'get_my_shop_orders.sql'
    fd = os.open(filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(definition)
    except OSError:
        filename.unlink(missing_ok=True)
        raise
    return digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('private_directory', type=Path)
    parser.add_argument('--port', type=int, default=54322)
    parser.add_argument('--database', default='postgres')
    parser.add_argument('--username', default='postgres')
    args = parser.parse_args()
    try:
        definition = read_definition(args.port,args.database,args.username)
        digest = stage_definition(definition,args.private_directory,EXPECTED_SHA256)
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        print(str(error) if isinstance(error, ValueError) else type(error).__name__,file=sys.stderr)
        return 1
    print(json.dumps({'definitions_staged':1,'sha256':digest,'scope':'private review only'}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
