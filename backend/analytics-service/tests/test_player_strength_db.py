"""The played role and the readers that depend on it, on the shared statistics fixture."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from shared import models
from shared.core.enums import LogStatsName
from shared.testing.facts import put_facts
from tests.ow_analytics import exports as ow


def _run(url: str, check: Callable[[AsyncSession], Awaitable[None]]) -> None:
    async def main() -> None:
        engine = create_async_engine(make_url(url).set(drivername="postgresql+asyncpg"))
        try:
            async with AsyncSession(engine, expire_on_commit=False) as session:
                await check(session)
        finally:
            await engine.dispose()

    asyncio.run(main())


async def _play(session: AsyncSession, ids: dict[str, int], hero: str, seconds: float) -> None:
    """The roster player of the main tournament spends ``seconds`` of its first map on ``hero``."""
    stat_id = await session.scalar(
        sa.select(models.StatDef.id).where(
            models.StatDef.discipline == "overwatch", models.StatDef.code == LogStatsName.HeroTimePlayed.value
        )
    )
    fact = {
        "match_id": ids["match"],
        "encounter_team_id": ids["encounter_team_home"],
        "workspace_member_id": ids["member"],
        "entity_id": ids[hero],
        "stat_id": stat_id,
        "value": seconds,
    }
    await session.run_sync(put_facts, [fact])


def test_the_played_role_is_the_hero_class_with_the_most_playtime(stats_parity_database) -> None:
    url, ids = stats_parity_database
    tournament = ids["tournament"]
    damage_player = ids["roster_tournament_member"]
    support_player = ids["roster_tournament_member_away"]
    removed_player = ids["roster_tournament_member_removed"]

    async def check(session: AsyncSession) -> None:
        assert await ow.load_played_roles(session, []) == {}
        # The support has no role on the roster: the maps still name one.
        await session.execute(sa.delete(models.PlayerRole).where(models.PlayerRole.player_id == support_player))
        assert await ow.load_played_roles(session, [tournament]) == {
            damage_player: "damage",
            support_player: "support",
            removed_player: "damage",
        }

        # Rostered as damage, but most of the tournament's playtime is on a support hero.
        await _play(session, ids, "hero_other", 100_000.0)
        assert (await ow.load_played_roles(session, [tournament]))[damage_player] == "support"

        # Heroes without a class leave the slot out: the caller keeps the roster role.
        await session.execute(
            sa.update(models.CatalogEntity).where(models.CatalogEntity.id == ids["hero_other"]).values(attrs={})
        )
        assert await ow.load_played_roles(session, [tournament]) == {damage_player: "damage", removed_player: "damage"}

    _run(url, check)


def test_a_role_swap_on_the_roster_alone_keeps_one_history(stats_parity_database) -> None:
    url, ids = stats_parity_database
    player = ids["roster_tournament_member"]

    async def check(session: AsyncSession) -> None:
        async def profile() -> dict:
            frame = await ow.load_player_signal_profile(session, ids["tournament"], workspace_id=ids["workspace"])
            return frame.set_index("player_id").loc[player].to_dict()

        before = await profile()
        assert before["role"] == "damage" and len(before["local_zscore_history"]) > 2

        # The organizer listed them as support in an earlier tournament and in this one; they played damage in both.
        for roster in (player, ids["roster_tournament_career_2_member"]):
            await session.execute(
                sa.update(models.PlayerRole)
                .where(models.PlayerRole.player_id == roster)
                .values(role_id=ids["role_support"])
            )
        session.expire_all()
        after = await profile()
        assert after["role"] == "damage"
        assert after["local_zscore_history"] == before["local_zscore_history"]

        # Playing support now is another cohort, with a history of its own.
        await _play(session, ids, "hero_other", 100_000.0)
        swapped = await profile()
        assert swapped["role"] == "support" and swapped["local_zscore_history"] == [before["local_zscore"]]

    _run(url, check)
