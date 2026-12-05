#!/usr/bin/env python3
"""Compose a private rollback-only Merchant reader rehearsal for an isolated database."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys

from stage_merchant_order_reader import EXPECTED_SHA256, REPOSITORY


DEADLINE_SHA = 'c557c1617ee34ad65045177e53a7c408247bf14530a1413d997c77885bbbee93'
PATCH_SHA = 'c0512617cb3771aae8a3e58ac05d092c600e318d82cf3b6ec51f0cc723f123da'

PREFLIGHT = """DO $preflight$
BEGIN
  IF to_regprocedure('public.get_my_shop_orders()') IS NOT NULL THEN
    RAISE EXCEPTION 'Restore rehearsal requires a database without the Merchant reader';
  END IF;
END
$preflight$;
"""

GRANTS = """REVOKE ALL ON FUNCTION public.get_my_shop_orders() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_shop_orders() TO authenticated;
"""


def verified_bytes(source, expected):
    result = source.read_bytes()
    if hashlib.sha256(result).hexdigest() != expected:
        raise ValueError('Input digest differs from the reviewed version')
    return result


def inner_transaction(sql):
    begin = re.search(rb'^BEGIN;[ \t]*$', sql, flags=re.MULTILINE)
    commit = re.search(rb'^COMMIT;\s*\Z', sql, flags=re.MULTILINE)
    if begin is None or commit is None or begin.end() >= commit.start():
        raise ValueError('Expected the reviewed transaction envelope')
    return sql[begin.end():commit.start()].strip()


def create_rehearsal(reader, deadline, patch):
    return b'\n\n'.join((
        b'BEGIN;',
        PREFLIGHT.encode(),
        inner_transaction(deadline),
        reader.rstrip().rstrip(b';') + b';',
        GRANTS.encode(),
        inner_transaction(patch),
        b'ROLLBACK;\n',
    ))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('private_directory', type=Path)
    parser.add_argument('deadline_candidate', type=Path)
    parser.add_argument('reader_patch', type=Path)
    args = parser.parse_args()
    try:
        out = args.private_directory.resolve(strict=True)
        if out.is_relative_to(REPOSITORY.resolve()) or not out.is_dir() or out.stat().st_mode & 0o077:
            raise ValueError('Use a private directory (0700) outside this repository')
        original = out / 'get_my_shop_orders.sql'
        if original.is_symlink() or not original.is_file() or original.stat().st_mode & 0o077:
            raise ValueError('The original reader file must be private and regular')
        bundle = create_rehearsal(
            verified_bytes(original, EXPECTED_SHA256),
            verified_bytes(args.deadline_candidate, DEADLINE_SHA),
            verified_bytes(args.reader_patch, PATCH_SHA),
        )
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        target = out / 'merchant-reader-rehearsal.sql'
        fd = os.open(target, flags, 0o600)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(bundle)
        except OSError:
            target.unlink(missing_ok=True)
            raise
    except (ValueError, OSError) as error:
        print(str(error) if isinstance(error, ValueError) else type(error).__name__, file=sys.stderr)
        return 1
    print(json.dumps({'verified_inputs': 3, 'transaction': 'rollback', 'sha256': hashlib.sha256(bundle).hexdigest()}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
