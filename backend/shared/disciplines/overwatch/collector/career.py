"""The profile half of an OverFast poll: the account's current profile, its career per season, what was played since the
last read and the account's rename-proof Blizzard id.

Transaction-neutral like ``service``: functions flush, the caller commits. The worker runs this after the poll's ranks
are committed, in a transaction of its own, so nothing here can cost an account its ranks.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.repository.ranks import CareerSnapshotRepository, GameAccountProfileRepository, PlaySessionRepository

from .domain import CareerSeries, ParsedProfile, Played, StoredFigures, changed_career, played_between
from .service import DISCIPLINE

#: How often an account's Blizzard id is (re)resolved through the player search. Re-resolving a known id keeps it
#: right after the account behind a BattleTag changes; the search is one extra request per account per period.
CANONICAL_REFRESH = timedelta(days=7)

profile_repo = GameAccountProfileRepository()
career_repo = CareerSnapshotRepository()
session_repo = PlaySessionRepository()


async def canonical_id(session: AsyncSession, social_account_id: int) -> str | None:
    """The account's Blizzard id, if one was ever resolved."""
    profile = await profile_repo.get_by_social_account_id(session, social_account_id)
    return profile.canonical_id if profile else None


async def _latest_series(
    session: AsyncSession, social_account_id: int
) -> dict[tuple[str, str, str], tuple[int | None, str]]:
    """The last written ``(season, digest)`` of every career series of one account; a series has a row per season."""
    snap = models.CareerSnapshot
    rows = await session.execute(
        sa.select(snap.platform, snap.queue, snap.character, snap.season, snap.digest)
        .where(snap.discipline == DISCIPLINE, snap.social_account_id == social_account_id)
        .ext(distinct_on(snap.platform, snap.queue, snap.character))
        .order_by(snap.platform, snap.queue, snap.character, snap.captured_at.desc(), snap.id.desc())
    )
    return {(platform, queue, character): (season, digest) for platform, queue, character, season, digest in rows}


async def _stored_figures(
    session: AsyncSession, social_account_id: int, changed: Sequence[CareerSeries]
) -> dict[tuple[str, str, str, int | None], StoredFigures]:
    """What is stored of the ``changed`` series, by ``(platform, queue, character, season)``: every season's row."""
    snap = models.CareerSnapshot
    rows = await session.execute(
        sa.select(snap.platform, snap.queue, snap.character, snap.season, snap.stats, snap.captured_at).where(
            snap.discipline == DISCIPLINE,
            snap.social_account_id == social_account_id,
            snap.character.in_({series.character for series in changed}),
        )
    )
    return {tuple(key): StoredFigures(stats, captured_at) for *key, stats, captured_at in rows}


def session_values(
    social_account_id: int, played: Played, *, previous_at: datetime | None, ended_at: datetime, captured_at: datetime
) -> dict[str, Any]:
    """One ``rank.play_session`` row."""
    return {
        "discipline": DISCIPLINE,
        "social_account_id": social_account_id,
        "platform": played.platform,
        "queue": played.queue,
        "season": played.season,
        "previous_at": previous_at,
        "ended_at": ended_at,
        "captured_at": captured_at,
        "games": played.games,
        "won": played.won,
        "lost": played.lost,
        "seconds": played.seconds,
        "characters": played.characters,
        "records": played.records,
    }


async def record(
    session: AsyncSession,
    *,
    social_account_id: int,
    profile: ParsedProfile,
    career: Sequence[CareerSeries] | None,
    now: datetime | None = None,
) -> tuple[int, bool]:
    """Rewrite the account's profile and the career series that changed since they were last written, and store what the
    account played in between (``rank.play_session``).

    ``career`` ``None`` means the profile showed a career the parser could not read: the stored series stay as they
    are rather than being read as "nothing changed" or "closed". So does an older copy of the profile than the one read
    last: its lower totals would be counted again on the way up. ``now`` is when the read was asked for: one that comes
    back after a later one was stored changes nothing. Returns the career series written and whether the account's
    Blizzard id is due for (re)resolution.
    """
    now = now or datetime.now(UTC)
    # Locked: two polls of one account at once would both count the same games.
    row = await profile_repo.get_by_social_account_id(session, social_account_id, for_update=True)
    if row is None:
        row = await profile_repo.create(
            session,
            models.GameAccountProfile(
                discipline=DISCIPLINE, social_account_id=social_account_id, fetched_at=now, created_at=now
            ),
        )
    elif row.fetched_at > now:
        return 0, False
    # What was played behind a closed profile is not told from its reopening.
    previous_at = row.career_read_at if row.is_public else None
    change, previous_change = profile.upstream_updated_at, row.upstream_updated_at
    if change is not None and previous_change is not None and change < previous_change <= now:
        career = None
    row.display_name = profile.display_name
    row.avatar_url = profile.avatar_url
    row.attrs = profile.attrs
    row.fetched_at = now
    row.is_public = profile.is_public
    if career is not None:
        row.upstream_updated_at = change
        row.career_read_at = now if profile.is_public else None

    changed = [] if career is None else changed_career(career, await _latest_series(session, social_account_id))
    written = 0
    if changed:
        if previous_at is not None:
            before = await _stored_figures(session, social_account_id, changed)
            ended_at = now
            if change is not None and change <= now and (previous_change is None or change > previous_change):
                ended_at = change
            played = [
                session_values(social_account_id, part, previous_at=previous_at, ended_at=ended_at, captured_at=now)
                for part in played_between(before, changed, now)
            ]
            if played:
                await session_repo.add_new(session, played)
        written = await career_repo.save(
            session,
            [
                {
                    "discipline": DISCIPLINE,
                    "social_account_id": social_account_id,
                    "platform": series.platform,
                    "queue": series.queue,
                    "season": series.season,
                    "character": series.character,
                    "stats": series.stats,
                    "digest": series.digest,
                    "captured_at": now,
                }
                # One key order for every poll: two of one account then wait for each other instead of deadlocking.
                for series in sorted(changed, key=lambda s: (s.platform, s.queue, s.character))
            ],
        )
    await session.flush()
    due = row.canonical_checked_at is None or row.canonical_checked_at <= now - CANONICAL_REFRESH
    return written, due


async def set_canonical_id(
    session: AsyncSession, *, social_account_id: int, canonical: str | None, now: datetime | None = None
) -> None:
    """Stamp a resolution attempt; a found id replaces the stored one, a miss keeps it."""
    row = await profile_repo.get_by_social_account_id(session, social_account_id)
    if row is None:
        return
    row.canonical_checked_at = now or datetime.now(UTC)
    if canonical is not None:
        row.canonical_id = canonical
    await session.flush()
