"""Tell the logs parsed before this release when each of their rounds began, so that a moment has its second in a VOD.

The decoder writes ``clock_s`` on every round from this release on (``shared.disciplines.overwatch.ingest``). This
reads the stored files of the tournaments that have a recorded broadcast again, the only place it is used, and adds
the missing numbers. Nothing else of a match changes.

Run from the release that has the decoder::

    docker compose -f docker-compose.production.yml run --rm --no-deps -T -w /app stats-svc \\
        python -m scripts.backfill_round_clocks plan
    ... python -m scripts.backfill_round_clocks apply

Both read every file, about a second for ten of them; ``apply`` writes in one transaction at the end and may be run
again. A match parsed again meanwhile is left as the decoder wrote it. There is nothing to undo: an older release
ignores the numbers, and dropping the key by hand would take other games' own data with it.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
from collections import Counter
from pathlib import Path

import sqlalchemy as sa
from pydantic_settings import SettingsConfigDict
from sqlalchemy.ext.asyncio import AsyncConnection

from shared.clients.s3 import S3Client
from shared.core.config import BaseServiceSettings
from shared.core.db import create_database_from_settings
from shared.disciplines.overwatch.ingest import round_clocks

_READERS = 8

_env_dir = Path(__file__).resolve().parent.parent / "env"


class _ScriptSettings(BaseServiceSettings):
    model_config = SettingsConfigDict(
        env_file=(str(_env_dir / "common.env"), ".env", ".env.prod"),
        env_file_encoding="utf-8",
        extra="ignore",
    )


_STORED = """
SELECT m.id, m.revision, j.raw_ref, j.content_hash, missing.rounds
FROM stats.match m
JOIN stats.ingest_job j ON j.id = m.ingest_job_id AND j.raw_status = 'available' AND j.content_hash IS NOT NULL
JOIN encounter.encounter e ON e.id = m.encounter_id
JOIN (SELECT match_id, array_agg(segment) AS rounds FROM stats.segment WHERE NOT attrs ? 'clock_s' GROUP BY match_id)
  missing ON missing.match_id = m.id
WHERE m.discipline = 'overwatch'
  AND EXISTS (SELECT 1 FROM stream.session s WHERE s.tournament_id = e.tournament_id)
ORDER BY m.id
"""

_ADD = """
UPDATE stats.segment SET attrs = attrs || jsonb_build_object('clock_s', CAST(:clock AS float8))
WHERE match_id = :match_id AND segment = :round AND NOT attrs ? 'clock_s'
  AND EXISTS (SELECT 1 FROM stats.match WHERE id = :match_id AND revision = :revision)
"""


async def read_all(conn: AsyncConnection, s3: S3Client) -> tuple[list[dict[str, float]], Counter[str]]:
    """The numbers to add, and how many matches were left alone for which reason."""
    matches = (await conn.execute(sa.text(_STORED))).all()
    slots = asyncio.Semaphore(_READERS)
    found: list[dict[str, float]] = []
    left: Counter[str] = Counter()

    async def read(match: sa.Row) -> None:
        async with slots:
            try:
                raw = await s3.get_object(match.raw_ref)
                if raw is None:
                    left["file_missing"] += 1
                    return
                if hashlib.sha256(raw).hexdigest() != match.content_hash.lower():
                    left["another_file"] += 1
                    return
                clocks = await asyncio.to_thread(round_clocks, raw, match.raw_ref)
            except Exception as exc:  # one file must not cost the others: it is counted, and read by the next run
                left[type(exc).__name__] += 1
                return
        rounds = [
            {"match_id": match.id, "revision": match.revision, "round": number, "clock": clock}
            for number, clock in clocks.items()
            if number in match.rounds
        ]
        if not rounds:
            left["no_clock_in_the_log"] += 1
        found.extend(rounds)

    async with asyncio.TaskGroup() as tasks:
        for match in matches:
            tasks.create_task(read(match))
    return found, left


async def main(command: str) -> None:
    settings = _ScriptSettings()
    engine = create_database_from_settings(settings, name="backfill-round-clocks").async_engine
    s3 = S3Client.from_settings(settings)
    await s3.start()
    try:
        async with engine.connect() as conn:
            found, left = await read_all(conn, s3)
        if command == "apply" and found:
            async with engine.begin() as conn:
                await conn.execute(sa.text(_ADD), found)
    finally:
        await s3.close()
        await engine.dispose()
    matches = len({row["match_id"] for row in found})
    print(f"{'added' if command == 'apply' else 'to add'}: {matches} matches, {len(found)} rounds")
    for reason, count in left.most_common():
        print(f"left alone, {reason}: {count} matches")


if __name__ == "__main__":
    # argparse: the release images carry no click.
    parser = argparse.ArgumentParser(description="Add each round's clock to the logs parsed before this release.")
    parser.add_argument("command", choices=("plan", "apply"), help="plan prints what apply would add, read-only")
    asyncio.run(main(parser.parse_args().command))
