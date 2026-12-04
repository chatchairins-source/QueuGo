#!/usr/bin/env python3
"""Unpack a decrypted QueueGo archive and verify the database restore inputs."""

import hashlib
from pathlib import Path, PurePosixPath
import re
import sys
import tarfile


CORE_FILES = {
    'roles.sql', 'schema.sql', 'data.sql', 'source-inventory.json',
    'storage-manifest.json', 'history-schema.sql', 'history-data.sql',
    'source-migration-manifest.json',
}


def unpack(archive_path: Path, destination: Path) -> None:
    destination.mkdir(mode=0o700)
    with tarfile.open(archive_path, 'r:gz') as archive:
        seen = set()
        for entry in archive.getmembers():
            path = PurePosixPath(entry.name)
            if (
                path.is_absolute() or '..' in path.parts or path in seen
                or not (entry.isfile() or entry.isdir())
            ):
                raise ValueError('Unexpected archive member path or type')
            seen.add(path)
        archive.extractall(destination, filter='data')

    checksums = {}
    for line in (destination / 'core.sha256').read_text(encoding='ascii').splitlines():
        match = re.fullmatch(r'([0-9a-f]{64})  ([a-z-]+\.[a-z]+)', line)
        if match is None or match.group(2) in checksums:
            raise ValueError('Invalid core checksum manifest')
        checksums[match.group(2)] = match.group(1)
    if checksums.keys() != CORE_FILES:
        raise ValueError('Core checksum manifest does not cover the expected inputs')
    for name, expected in checksums.items():
        with (destination / name).open('rb') as source:
            actual = hashlib.file_digest(source, 'sha256').hexdigest()
        if actual != expected:
            raise ValueError('Core backup checksum mismatch')
    if not (destination / 'storage').is_dir():
        raise ValueError('Storage backup directory is missing')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: unpack-backup-drill.py ARCHIVE NEW_DIRECTORY')
    try:
        unpack(Path(sys.argv[1]), Path(sys.argv[2]))
    except (OSError, ValueError, tarfile.TarError) as error:
        print(f'Backup archive verification failed: {type(error).__name__}', file=sys.stderr)
        raise SystemExit(1) from None
    print('Backup archive core inputs verified')
