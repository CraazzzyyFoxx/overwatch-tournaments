"""Give the old Overwatch logs without kills the captures, payload and rounds their files have always held.

The decoder keeps those rows from this release on (``shared.disciplines.overwatch.objectives``); a log parsed before it
has an empty timeline. This reads each stored file again and only adds its events. Replaying the log, as
``deadlock_purchases_replay`` does, would write its statistics anew.

Run from the release that declares the event types, once its stats service has started::

    docker compose -f docker-compose.production.yml run --rm --no-deps -T -w /app stats-svc \\
        python -m scripts.backfill_objective_events plan
    ... python -m scripts.backfill_objective_events apply
    ... python -m scripts.backfill_objective_events rollback --run <id printed by apply>

``plan`` and ``apply`` read every file, so each takes a couple of minutes; ``apply`` writes in one transaction at the
end. A match that has its events is not read again. A match parsed again since keeps the events the decoder gave it.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import uuid
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import sqlalchemy as sa
from pydantic_settings import SettingsConfigDict
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from shared import models
from shared.clients.s3 import S3Client
from shared.core.config import BaseServiceSettings
from shared.core.db import create_database_from_settings
from shared.disciplines.overwatch.ingest import decode_objectives
from shared.disciplines.overwatch.objectives import OBJECTIVE_EVENT_CODES

ACTION, UNDONE = "match_objectives.add", "match_objectives.remove"
_READERS = 8

_env_dir = Path(__file__).resolve().parent.parent / "env"


class _ScriptSettings(BaseServiceSettings):
    model_config = SettingsConfigDict(
        env_file=(str(_env_dir / "common.env"), ".env", ".env.prod"),
        env_file_encoding="utf-8",
        extra="ignore",
    )


@dataclass(frozen=True, slots=True)
class Stored:
    match_id: int
    revision: int
    mode: str
    raw_ref: str
    content_hash: str
    #: ``encounter_team_id`` of the log's first and second team.
    seats: tuple[int, int]


_STORED = """
SELECT m.id, m.revision, mode.slug AS mode, j.raw_ref, j.content_hash,
       array_agg(mt.encounter_team_id ORDER BY mt.source_position) AS seats
FROM stats.match m
JOIN stats.ingest_job j ON j.id = m.ingest_job_id AND j.raw_status = 'available' AND j.content_hash IS NOT NULL
JOIN catalog.entity mode ON mode.id = m.mode_entity_id
JOIN stats.match_team mt ON mt.match_id = m.id
WHERE m.discipline = 'overwatch' AND mode.slug <> 'push'  -- Push logs no objective
  AND NOT EXISTS (SELECT 1 FROM stats.event e JOIN stats.event_type k ON k.id = e.type_id
                  WHERE e.match_id = m.id AND k.code = ANY(:codes))
GROUP BY m.id, mode.slug, j.raw_ref, j.content_hash
HAVING count(*) = 2
ORDER BY m.id
"""


def event_rows(stored: Stored, raw: bytes) -> list[dict[str, Any]]:
    """The match's new events without their type ids; refuses a file that is not the one the match was read from."""
    if hashlib.sha256(raw).hexdigest() != stored.content_hash.lower():
        raise ValueError(f"{stored.raw_ref} is not the file the match was read from")
    seat = dict(zip(("home", "away"), stored.seats, strict=True))
    return [
        {
            "match_id": stored.match_id,
            "segment": event["segment"],
            "t": event["t"],
            "type": event["type"],
            "actor_team_id": seat.get(event["actor_team"]),
            "target_team_id": seat.get(event.get("target_team")),
            "data": event["data"],
        }
        for event in decode_objectives(raw, stored.mode, stored.raw_ref)
    ]


async def read_all(
    engine: AsyncEngine, s3: S3Client
) -> tuple[dict[Stored, list[dict[str, Any]]], list[tuple[Stored, str]]]:
    """``(match -> its events, the matches left alone with the reason)``."""
    async with engine.connect() as conn:
        found = await conn.execute(sa.text(_STORED), {"codes": ["kill", *OBJECTIVE_EVENT_CODES]})
        matches = [
            Stored(row.id, row.revision, row.mode, row.raw_ref, row.content_hash, tuple(row.seats)) for row in found
        ]
    slots = asyncio.Semaphore(_READERS)
    ready: dict[Stored, list[dict[str, Any]]] = {}
    left: list[tuple[Stored, str]] = []

    async def read(stored: Stored) -> None:
        async with slots:
            try:
                raw = await s3.get_object(stored.raw_ref)
                rows = None if raw is None else await asyncio.to_thread(event_rows, stored, raw)
            except Exception as exc:  # one file must not cost the others: it is reported, and read by the next run
                left.append((stored, type(exc).__name__))
                return
        if rows is None:
            left.append((stored, "file_missing"))
            return
        if rows:
            ready[stored] = rows
        else:
            left.append((stored, "nothing_logged"))

    async with asyncio.TaskGroup() as tasks:
        for stored in matches:
            tasks.create_task(read(stored))
    return ready, left


async def _type_ids(conn: AsyncConnection) -> dict[str, int]:
    kind = models.EventType
    ids = dict(
        (
            await conn.execute(
                sa.select(kind.code, kind.id).where(
                    kind.discipline == "overwatch", kind.code.in_(OBJECTIVE_EVENT_CODES)
                )
            )
        ).all()
    )
    if len(ids) != len(OBJECTIVE_EVENT_CODES):
        raise SystemExit("the event types are not declared yet: start this release's stats service first")
    return ids


async def _with_objectives(conn: AsyncConnection, types: dict[str, int]) -> set[int]:
    event = models.StatsEvent
    return set(await conn.scalars(sa.select(event.match_id).where(event.type_id.in_(types.values())).distinct()))


async def _unchanged(conn: AsyncConnection, revisions: dict[int, int]) -> set[int]:
    """The matches still at the revision they were read at, locked until the transaction ends."""
    match = models.StatsMatch
    rows = await conn.execute(
        sa.select(match.id, match.revision).where(match.id.in_(revisions)).order_by(match.id).with_for_update()
    )
    return {row.id for row in rows if row.revision == revisions[row.id]}


async def _record(conn: AsyncConnection, action: str, after: dict[str, Any]) -> None:
    await conn.execute(
        sa.text(
            "INSERT INTO audit_log (source, action, entity_type, after_json) "
            "VALUES ('system', :action, 'stats_event', CAST(:after AS jsonb))"
        ),
        {"action": action, "after": json.dumps(after)},
    )


async def add(conn: AsyncConnection, ready: dict[Stored, list[dict[str, Any]]]) -> tuple[str, set[int]]:
    """Insert the events in the caller's transaction; returns the run id and the matches written."""
    run, types = uuid.uuid4().hex, await _type_ids(conn)
    revisions = {stored.match_id: stored.revision for stored in ready}
    # Asked again under the locks: another run may have written them while this one was reading.
    kept = await _unchanged(conn, revisions) - await _with_objectives(conn, types)
    rows = [
        {**{key: value for key, value in row.items() if key != "type"}, "type_id": types[row["type"]]}
        for stored, events in ready.items()
        if stored.match_id in kept
        for row in events
    ]
    event = models.StatsEvent.__table__
    added = list(await conn.scalars(sa.insert(event).returning(event.c.id), rows)) if rows else []
    await _record(conn, ACTION, {"run": run, "matches": sorted(kept), "events": added})
    return run, kept


async def remove(conn: AsyncConnection, run: str) -> tuple[int, int]:
    """Delete the events ``run`` added, by their ids; returns ``(events deleted, events gone already)``."""
    added = await conn.scalar(
        sa.text("SELECT after_json -> 'events' FROM audit_log WHERE action = :action AND after_json ->> 'run' = :run"),
        {"action": ACTION, "run": run},
    )
    if added is None:
        raise SystemExit(f"no run {run}")
    # One array, not a parameter per id: there are more events than a statement takes parameters.
    result = await conn.execute(
        sa.text("DELETE FROM stats.event WHERE id = ANY(CAST(:ids AS bigint[]))"), {"ids": added}
    )
    await _record(conn, UNDONE, {"run": run, "deleted": result.rowcount})
    return result.rowcount, len(added) - result.rowcount


def describe(ready: dict[Stored, list[dict[str, Any]]], left: Sequence[tuple[Stored, str]]) -> str:
    modes = Counter(stored.mode for stored in ready)
    types = Counter(row["type"] for rows in ready.values() for row in rows)
    lines = [
        f"to add: {len(ready)} matches, {sum(types.values())} events",
        *(f"  {mode}: {count} matches" for mode, count in modes.most_common()),
        *(f"  {code}: {count} events" for code, count in types.most_common()),
    ]
    for reason, count in Counter(reason for _, reason in left).most_common():
        examples = [stored.match_id for stored, why in left if why == reason][:5]
        lines.append(f"left alone, {reason}: {count} matches, e.g. {examples}")
    return "\n".join(lines)


async def main(args: argparse.Namespace) -> None:
    settings = _ScriptSettings()
    engine = create_database_from_settings(settings, name="backfill-objective-events").async_engine
    try:
        if args.command == "rollback":
            async with engine.begin() as conn:
                deleted, gone = await remove(conn, args.run)
            print(f"deleted {deleted} events; {gone} were gone already")
            return
        s3 = S3Client.from_settings(settings)
        await s3.start()
        try:
            ready, left = await read_all(engine, s3)
        finally:
            await s3.close()
        if args.command == "apply" and ready:
            async with engine.begin() as conn:
                run, kept = await add(conn, ready)
            print(f"run {run}: {len(kept)} matches written", flush=True)
        print(describe(ready, left))
    finally:
        await engine.dispose()


if __name__ == "__main__":
    # argparse: the release images carry no click.
    parser = argparse.ArgumentParser(description="Add the objective events of old Overwatch logs without kills.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("plan", help="print what `apply` would add, read-only")
    commands.add_parser("apply", help="add it, in one transaction")
    commands.add_parser("rollback", help="undo one `apply`").add_argument("--run", required=True)
    asyncio.run(main(parser.parse_args()))
