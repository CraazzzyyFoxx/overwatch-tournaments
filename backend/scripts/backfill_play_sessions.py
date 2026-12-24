"""Give the play sessions the five weeks before the collector wrote them, from a dump that still has their polls.

Until ``careercur01`` every poll that saw a career move kept its own ``rank.career_snapshot`` rows; that migration left
the newest per season. The difference of two neighbouring polls is a session, told exactly as the collector tells it
(``played_between``). What was played between the dump and the release cannot be told apart any more: it becomes one
session per account and queue, from the dump to the first read the collector made as this release does.

Run once the release that writes sessions is live, with the table's rows from the dump on stdin::

    pg_restore --data-only -n rank -t career_snapshot -f - <dump from before careercur01> \\
        | docker compose -f docker-compose.production.yml run --rm --no-deps -T -w /app stats-svc \\
            python -m scripts.backfill_play_sessions plan
    ... python -m scripts.backfill_play_sessions apply

``plan`` writes nothing. ``apply`` writes everything in one transaction, once, and leaves the ids in ``audit_log``.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import sqlalchemy as sa
from pydantic_settings import SettingsConfigDict
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.config import BaseServiceSettings
from shared.core.db import create_database_from_settings
from shared.disciplines.overwatch.collector.career import session_repo, session_values
from shared.disciplines.overwatch.collector.domain import (
    ACCOUNT_TOTAL,
    PLAYED_STATS,
    RECORD_STATS,
    CareerSeries,
    StoredFigures,
    played_between,
)
from shared.disciplines.overwatch.collector.service import DISCIPLINE
from shared.disciplines.overwatch.collector.sessions import SPREAD_GAP

ACTION = "play_session.backfill"
UNDONE = "play_session.backfill_undone"
_BATCH = 1000

#: Blizzard's profiles stood still for most accounts from the first moment, and moved again within the window: the
#: median session of the window is 24 games against the usual 5.
STALE_FROM = datetime(2026, 12, 9, 21, tzinfo=UTC)
RECOVERED = (datetime(2026, 12, 19, 12, 25, tzinfo=UTC), datetime(2026, 12, 19, 19, tzinfo=UTC))

_TOTALS = ("games_played", "games_won", "games_lost", "time_played")
_KEPT = {*PLAYED_STATS, *(("game", key) for key in _TOTALS), *(("best", key) for key in RECORD_STATS)}

#: The polls of one account by their moment, and the figures of its series by ``played_between``'s key.
Polls = dict[datetime, list[CareerSeries]]
Stored = dict[tuple[str, str, str, int | None], StoredFigures]

_env_dir = Path(__file__).resolve().parent.parent / "env"


class _ScriptSettings(BaseServiceSettings):
    model_config = SettingsConfigDict(
        env_file=(str(_env_dir / "common.env"), ".env", ".env.prod"),
        env_file_encoding="utf-8",
        extra="ignore",
    )


def _reduced(stats: Mapping[str, Mapping[str, float]]) -> dict[str, dict[str, float]]:
    kept: dict[str, dict[str, float]] = {}
    for category, key in _KEPT:
        value = (stats.get(category) or {}).get(key)
        if value is not None:
            kept.setdefault(category, {})[key] = value
    return kept


def read_dump(lines: Iterable[str]) -> dict[int, Polls]:
    """Every account's polls out of ``pg_restore``'s ``COPY rank.career_snapshot (…) FROM stdin`` text."""
    accounts: dict[int, Polls] = {}
    columns: list[str] | None = None
    for line in lines:
        if columns is None:
            if line.startswith("COPY rank.career_snapshot "):
                columns = [name.strip(' "') for name in line[line.index("(") + 1 : line.index(")")].split(",")]
            continue
        if line.startswith("\\."):
            if accounts:
                return accounts
            break
        row = dict(zip(columns, line.rstrip("\n").split("\t"), strict=True))
        if row["discipline"] != DISCIPLINE:
            continue
        accounts.setdefault(int(row["social_account_id"]), {}).setdefault(
            datetime.fromisoformat(row["captured_at"]), []
        ).append(
            CareerSeries(
                platform=sys.intern(row["platform"]),
                queue=sys.intern(row["queue"]),
                season=None if row["season"] == "\\N" else int(row["season"]),
                character=sys.intern(row["character"]),
                # COPY doubles a backslash.
                stats=_reduced(json.loads(row["stats"].replace("\\\\", "\\"))),
                digest="",
            )
        )
    # Every other end is a stream cut short: half a history counts the other half as played since.
    raise SystemExit("no complete rank.career_snapshot on stdin")


def _previous(last_change: datetime | None, seen_at: datetime) -> datetime | None:
    """The read before a session, which the dump does not have: known only where Blizzard stood still."""
    if last_change is None or not RECOVERED[0] <= seen_at < RECOVERED[1] or seen_at - last_change <= SPREAD_GAP:
        return None
    return max(last_change, STALE_FROM)


def sessions_of_dump(account_id: int, polls: Polls) -> tuple[list[dict[str, Any]], Stored]:
    """The account's sessions in the dump, and its figures as the dump leaves them."""
    stored: Stored = {}
    rows: list[dict[str, Any]] = []
    last_change: datetime | None = None
    for seen_at in sorted(polls):
        previous_at = _previous(last_change, seen_at)
        rows += (
            session_values(account_id, played, previous_at=previous_at, ended_at=seen_at, captured_at=seen_at)
            for played in played_between(stored, polls[seen_at], seen_at)
        )
        for series in polls[seen_at]:
            key = (series.platform, series.queue, series.character, series.season)
            stored[key] = StoredFigures(series.stats, seen_at)
        last_change = seen_at
    return rows, stored


def _played_in(row: models.PlaySession, character: str) -> Mapping[str, float]:
    """The session's counters of one character, or of the whole account."""
    if character != ACCOUNT_TOTAL:
        return row.characters.get(character, {})
    return dict(zip(_TOTALS, (row.games, row.won, row.lost, row.seconds), strict=True))


def sessions_since_dump(
    account_id: int,
    stored: Stored,
    changed: Sequence[tuple[CareerSeries, datetime]],
    live: Sequence[models.PlaySession],
    dumped_at: datetime,
) -> list[dict[str, Any]]:
    """What the account played after the dump and before the first session the collector told itself: its present
    totals (``changed``, with the moment each last moved) less the ``live`` sessions, against the dump's.

    Records are left out: a best figure says nothing about when it was set.
    """
    by_season: dict[int | None, list[tuple[CareerSeries, datetime]]] = {}
    for series, last_change in changed:
        told = [
            _played_in(row, series.character)
            for row in live
            if (row.platform, row.queue, row.season) == (series.platform, series.queue, series.season)
        ]
        stats = {
            category: {key: value - sum(counters.get(key, 0) for counters in told) for key, value in values.items()}
            for category, values in series.stats.items()
            if category != "best"
        }
        by_season.setdefault(series.season, []).append((replace(series, stats=stats), last_change))
    first_live = [row.previous_at for row in live if row.previous_at is not None]
    rows: list[dict[str, Any]] = []
    for before_live in by_season.values():
        ended_at = min([max(last_change for _, last_change in before_live), *first_live])
        rows += (
            session_values(account_id, played, previous_at=dumped_at, ended_at=ended_at, captured_at=ended_at)
            for played in played_between(stored, [series for series, _ in before_live], ended_at)
        )
    return rows


async def _changed_since(session: AsyncSession, dumped_at: datetime) -> dict[int, list[tuple[CareerSeries, datetime]]]:
    snap = models.CareerSnapshot
    # Only the counters in question: a full row is a few kilobytes.
    kept = sa.func.jsonb_build_object(
        *(
            part
            for category in ("game", "combat", "assists")
            for part in (sa.literal(category, sa.Text), snap.stats[category])
        )
    )
    changed: dict[int, list[tuple[CareerSeries, datetime]]] = {}
    for account_id, platform, queue, season, character, captured_at, stats in await session.execute(
        sa.select(
            snap.social_account_id, snap.platform, snap.queue, snap.season, snap.character, snap.captured_at, kept
        ).where(snap.discipline == DISCIPLINE, snap.captured_at > dumped_at)
    ):
        series = CareerSeries(platform, queue, season, character, _reduced(stats), "")
        changed.setdefault(account_id, []).append((series, captured_at))
    return changed


async def collect(
    session: AsyncSession, accounts: Mapping[int, Polls], dumped_at: datetime
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """The sessions the dump tells, and the ones between it and the collector's own."""
    known = set(await session.scalars(sa.select(models.SocialAccount.id)))
    changed = await _changed_since(session, dumped_at)
    live: dict[int, list[models.PlaySession]] = {}
    row = models.PlaySession
    for stored_row in await session.scalars(
        sa.select(row).where(row.discipline == DISCIPLINE, row.captured_at > dumped_at)
    ):
        live.setdefault(stored_row.social_account_id, []).append(stored_row)

    dumped: list[dict[str, Any]] = []
    since: list[dict[str, Any]] = []
    for account_id, polls in accounts.items():
        if account_id not in known:  # unlinked since the dump
            continue
        found, stored = sessions_of_dump(account_id, polls)
        dumped += found
        own = live.get(account_id, [])
        since += sessions_since_dump(account_id, stored, changed.get(account_id, []), own, dumped_at)
    return dumped, since


def describe(dumped: Sequence[dict[str, Any]], since: Sequence[dict[str, Any]]) -> str:
    def told(name: str, rows: Sequence[dict[str, Any]]) -> str:
        if not rows:
            return f"{name}: none"
        accounts, games = len({row["social_account_id"] for row in rows}), sum(row["games"] for row in rows)
        ended = [row["ended_at"] for row in rows]
        return f"{name}: {len(rows)} of {accounts} accounts, {games} games, {min(ended):%d %b} to {max(ended):%d %b}"

    late = [row for row in dumped if row["previous_at"] is not None]
    return "\n".join(
        (
            told("sessions in the dump", dumped),
            told("  of them published late", late),
            told("from the dump to the release", since),
        )
    )


async def main(args: argparse.Namespace) -> None:
    accounts = read_dump(sys.stdin)
    dumped_at = max(moment for polls in accounts.values() for moment in polls)
    print(f"the last poll in the dump: {dumped_at}")
    database = create_database_from_settings(_ScriptSettings(), name="backfill-play-sessions")
    try:
        async with database.async_session_maker() as session:
            # One view of the totals and of the sessions the running collector adds to them.
            await session.connection(execution_options={"isolation_level": "REPEATABLE READ"})
            standing = sa.text(
                "SELECT count(*) FILTER (WHERE action = :action) > count(*) FILTER (WHERE action = :undone) FROM audit_log"
            )
            if await session.scalar(standing, {"action": ACTION, "undone": UNDONE}):
                # A second look back could not tell what a profile showed on being reopened from play.
                raise SystemExit(f"already applied: see audit_log, action {ACTION}")
            dumped, since = await collect(session, accounts, dumped_at)
            print(describe(dumped, since))
            if args.command == "plan":
                return
            rows = [*dumped, *since]
            added: list[int] = []
            for start in range(0, len(rows), _BATCH):
                added += await session_repo.add_new(session, rows[start : start + _BATCH])
            await session.execute(
                sa.text(
                    "INSERT INTO audit_log (source, action, entity_type, after_json) "
                    "VALUES ('system', :action, 'play_session', CAST(:after AS jsonb))"
                ),
                {
                    "action": ACTION,
                    "after": json.dumps({"dumped_at": dumped_at.isoformat(), "sessions": added}),
                },
            )
            await session.commit()
            print(f"{len(added)} sessions written")
    finally:
        await database.async_engine.dispose()


if __name__ == "__main__":
    # argparse: the release images carry no click.
    parser = argparse.ArgumentParser(description="Add the play sessions from before the collector wrote them.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("plan", help="print what `apply` would add, read-only")
    commands.add_parser("apply", help="add it, in one transaction")
    asyncio.run(main(parser.parse_args()))
