"""Make the small copies of the avatars uploaded before this release.

``upload_avatar`` stores a 128 px WebP beside every new avatar of an account or a player. This does the same for the
files already under ``avatars/users/`` and ``avatars/players/``; until it has run, their lists load the originals.

Run once the release is live::

    docker compose -f docker-compose.production.yml run --rm --no-deps -T -w /app identity-svc \\
        python -m scripts.backfill_small_avatars --dry-run
    ... python -m scripts.backfill_small_avatars

``--dry-run`` reads the files and stores nothing. A file that has a copy is skipped, so it may be run again. A file it
cannot read is named and skipped: the site shows its original, as before.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

from botocore.exceptions import ClientError
from pydantic_settings import SettingsConfigDict

from shared.clients.s3 import S3Client, StorageUnavailableError
from shared.clients.s3.client import small_avatar_key
from shared.clients.s3.upload import SMALL_COPY_ENTITIES, make_small_avatar, store_small_avatar
from shared.core.config import BaseServiceSettings

_env_dir = Path(__file__).resolve().parent.parent / "env"


class _ScriptSettings(BaseServiceSettings):
    model_config = SettingsConfigDict(
        env_file=(str(_env_dir / "common.env"), ".env", ".env.prod"),
        env_file_encoding="utf-8",
        extra="ignore",
    )


async def backfill(s3: S3Client, *, dry_run: bool) -> int:
    """Store the missing copies; returns how many could not be stored."""
    stored = {key for entity in SMALL_COPY_ENTITIES for key in await s3.list_objects(f"avatars/{entity}/")}
    originals = sorted(key for key in stored if not key.endswith(".small.webp"))
    missing = [key for key in originals if small_avatar_key(key) not in stored]
    made = unreadable = failed = before = after = 0
    for key in missing:
        try:
            data = await s3.get_object(key)
            if data is None:  # replaced since the listing
                continue
            small = await asyncio.to_thread(make_small_avatar, data)
        except (ValueError, ClientError, StorageUnavailableError) as exc:
            print(f"cannot read {key}: {exc}")
            unreadable += 1
            continue
        if not dry_run and not await store_small_avatar(s3, key, small):
            print(f"cannot store the copy of {key}")
            failed += 1
            continue
        made += 1
        before += len(data)
        after += len(small)
    print(f"{len(originals)} avatars, {len(originals) - len(missing)} already had a copy")
    print(f"{'to make' if dry_run else 'made'}: {made} copies, {before / 1024:.0f} KB -> {after / 1024:.0f} KB")
    print(f"unreadable: {unreadable}, failed to store: {failed}")
    return failed


async def main(dry_run: bool) -> int:
    s3 = S3Client.from_settings(_ScriptSettings())
    await s3.start()
    try:
        return await backfill(s3, dry_run=dry_run)
    finally:
        await s3.close()


if __name__ == "__main__":
    # argparse: the release images carry no click.
    parser = argparse.ArgumentParser(description="Make the small copies of the avatars uploaded before this release.")
    parser.add_argument("--dry-run", action="store_true", help="print counts and sizes, store nothing")
    sys.exit(1 if asyncio.run(main(parser.parse_args().dry_run)) else 0)
