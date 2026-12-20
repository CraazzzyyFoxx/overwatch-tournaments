"""Daily Overwatch snapshots. A build after the year ends seals that year permanently."""

from collections import defaultdict
from collections.abc import AsyncIterator
from datetime import date, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import delete, exists, insert, literal, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared.models import AuthUser, RecapInvitation, RecapProfile, RecapSeason, User, Workspace
from shared.services.notifications import PersonalNotification, notify_users

from ..core import db
from . import recap_announcement
from .recap_export import build_export

FIRST_YEAR = 2026
_READY_COUNTS = ("tournaments", "series", "mixes", "rounds")


def today_msk() -> date:
    return datetime.now(ZoneInfo("Europe/Moscow")).date()


def phase(season: RecapSeason, today: date) -> str:
    launch = date(season.year, 12, 25)
    if today < launch or season.built_on < launch:
        return "preview"
    return "frozen" if season.built_on.year > season.year else "open"


def campaign_year(today: date) -> int | None:
    """The season whose in-site notice is still being delivered: Dec 25 through Jan 31 (MSK), inclusive."""
    if today.month == 12 and today.day >= 25:
        return today.year
    return today.year - 1 if today.month == 1 else None


async def public_spaces(session: AsyncSession) -> set[str]:
    ids = await session.scalars(select(Workspace.id).where(Workspace.is_active, ~Workspace.is_hidden))
    return {str(wid) for wid in ids}


def visible_scopes(scopes: dict, public: set[str]) -> set[str]:
    # A formerly public community can become hidden after the daily build. Its aggregate is stale too.
    if scopes.keys() <= public | {"all"}:
        return set(scopes)
    return scopes.keys() & public


def years_due(today: date, builds: dict[int, date]) -> list[int]:
    due = []
    for year in range(FIRST_YEAR, today.year + (today.month == 12)):
        last = builds.get(year)
        if last is None or (last.year <= year and last < today):
            due.append(year)
    return due


async def calculate(session: AsyncSession, year: int, today: date) -> dict[str, Any]:
    # The standalone export wraps this single consistent SELECT in a psql transaction and header/footer.
    script = Path(__file__).with_name("recap.sql").read_text(encoding="utf-8")
    start = script.index("WITH bounds AS")
    end = script.index(";\nSELECT json_build_array('end')", start)
    query = text(script[start:end].replace(":'year'", "(:year)"))
    await session.execute(text("SET LOCAL TIME ZONE 'Europe/Moscow'"))
    await session.execute(text("SET LOCAL jit = off"))

    rows = await session.stream_scalars(query, {"year": year})

    async def records() -> AsyncIterator[list]:
        yield ["year", year, today.isoformat()]
        async for row in rows:
            yield row
        yield ["end"]

    try:
        return await build_export(records())
    finally:
        await rows.close()


async def save_snapshot(session: AsyncSession, data: dict[str, Any], today: date) -> None:
    year = data["year"]
    scopes = {}
    profiles: dict[int, dict[str, Any]] = defaultdict(dict)
    for scope in data["scopes"]:
        if not scope["players"]:
            continue
        sid = scope["id"]
        scopes[sid] = {"name": scope["name"], "community": scope["community"]}
        for player in scope["players"]:
            profiles[int(player["id"])][sid] = player
    values = {"built_on": today, "scopes": scopes}
    stmt = (
        pg_insert(RecapSeason)
        .values(year=year, **values)
        .on_conflict_do_update(
            index_elements=[RecapSeason.year],
            set_=values,
            where=RecapSeason.built_on <= date(year, 12, 31),
        )
        .returning(RecapSeason.year)
    )
    if await session.scalar(stmt) is None:
        return
    await session.execute(delete(RecapProfile).where(RecapProfile.year == year))
    if profiles:
        await session.execute(
            insert(RecapProfile),
            [{"player_id": pid, "year": year, "stories": stories} for pid, stories in profiles.items()],
        )


async def notify_ready(session: AsyncSession, year: int, today: date) -> int:
    """One in-bell ``recap.ready`` per active account with its own public all-communities story; returns the count.

    ``recap_invitation`` is the once-per-account-and-season ledger: the claim is a single ``INSERT .. ON CONFLICT DO
    NOTHING``, so concurrent ticks cannot both notify, and it rides the notification's transaction, so a failure
    leaves neither. Never DMs: ``recap.ready`` is in no DM group. Safe to call every tick -- a season that is not yet
    built for the launch (preview), or whose aggregate is hidden, notifies nobody, and a settled one is one cheap
    anti-join.
    """
    season = await session.get(RecapSeason, year)
    if not season or phase(season, today) == "preview":
        return 0
    if "all" not in visible_scopes(season.scopes, await public_spaces(session)):
        return 0
    claim = (
        pg_insert(RecapInvitation)
        .from_select(
            ["owner_id", "year"],
            select(AuthUser.id, literal(year))
            .select_from(RecapProfile)
            .join(User, User.id == RecapProfile.player_id)
            .join(AuthUser, AuthUser.id == User.auth_user_id)
            .where(
                RecapProfile.year == year,
                RecapProfile.stories.has_key("all"),
                AuthUser.is_active,
                ~exists().where(RecapInvitation.owner_id == AuthUser.id, RecapInvitation.year == year),
            ),
        )
        .on_conflict_do_nothing()
        .returning(RecapInvitation.owner_id)
    )
    claimed = (await session.scalars(claim)).all()
    if not claimed:
        return 0
    stories = await session.execute(
        select(User.auth_user_id, RecapProfile.stories["all"]["stats"])
        .join(User, User.id == RecapProfile.player_id)
        .where(RecapProfile.year == year, User.auth_user_id.in_(claimed))
    )
    # shortcut: one transaction for the whole first-day fan-out, split into batches if one night's rows ever hurt.
    await notify_users(
        session,
        kind="recap.ready",
        notifications=[
            PersonalNotification(
                recipient_auth_user_id=owner_id,
                payload={"year": year, **{k: int(stats.get(k, 0)) for k in _READY_COUNTS}},
                dedupe_key=f"recap:{year}",
            )
            for owner_id, stats in stories.all()
        ],
    )
    return len(claimed)


async def tick() -> None:
    today = today_msk()
    async with db.async_session_maker.begin() as session:
        if not await session.scalar(text("SELECT pg_try_advisory_xact_lock(hashtext('stats.annual_recap'))")):
            return
        builds = dict((await session.execute(select(RecapSeason.year, RecapSeason.built_on))).tuples().all())
        for year in years_due(today, builds):
            snapshot = await calculate(session, year, today)
            await save_snapshot(session, snapshot, today)

    # The link must resolve before the notice or the outbox entry becomes visible.
    year = campaign_year(today)
    if year is not None:
        async with db.async_session_maker.begin() as session:
            await notify_ready(session, year, today)

    if today.month != 12 or today.day < 25 or not recap_announcement.is_configured():
        return
    async with db.async_session_maker.begin() as session:
        claim = (
            update(RecapSeason)
            .where(
                RecapSeason.year == today.year,
                RecapSeason.built_on == today,
                RecapSeason.scopes["all"].is_not(None),
                RecapSeason.announced.is_(False),
            )
            .values(announced=True)
            .returning(RecapSeason.year)
        )
        if await session.scalar(claim):
            await recap_announcement.announce(today.year)
