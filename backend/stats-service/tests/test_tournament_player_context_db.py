"""Whom the tournament's MVP list says a player played for, how high, on what division and characters."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from inspect import unwrap
from typing import Any

import pytest
import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from shared import models
from shared.core import enums
from shared.division_grid import DEFAULT_GRID
from shared.repository.stats_queries import ranked_tournament_ids
from shared.services.division_grid.resolution import resolve_tournament_division
from shared.testing import configure_test_cache
from src.schemas.user import TournamentPlayerContext
from src.services.user.service import UserService

users = UserService.of("overwatch")
IMPACT = enums.LogStatsName.ImpactRank


def _contexts(
    stats_parity_database: tuple[str, dict[str, int]],
    change: Callable[[AsyncSession, dict[str, int]], Awaitable[None]] | None = None,
) -> tuple[dict[int, TournamentPlayerContext], dict[int, int], dict[str, int]]:
    """Every player's context after ``change``, checked to be the same on both reads, and their placed maps."""
    url, ids = stats_parity_database

    async def run() -> Any:
        configure_test_cache()
        engine = create_async_engine(make_url(url).set(drivername="postgresql+asyncpg"))
        try:
            async with AsyncSession(engine, expire_on_commit=False) as session:
                if change is not None:
                    await change(session, ids)
                    await session.flush()
                board = await users.get_tournament_leaderboard(session, ids["tournament"], IMPACT)
                stats = await unwrap(UserService.get_tournament_player_stats)(users, session, ids["tournament"])
                return board.entries, stats.players
        finally:
            await engine.dispose()

    entries, players = asyncio.run(run())
    fields = set(TournamentPlayerContext.model_fields)
    contexts = {row.player_id: TournamentPlayerContext(**row.model_dump(include=fields)) for row in players}
    assert {row.player_id: TournamentPlayerContext(**row.model_dump(include=fields)) for row in entries} == contexts
    return contexts, {row.player_id: row.maps for row in players}, ids


def _division(rank: int) -> int | None:
    return resolve_tournament_division(rank, tournament_grid=DEFAULT_GRID)


async def _own_maps(session: AsyncSession, ids: dict[str, int], member: str) -> list[int]:
    line = models.StatsMatchLine
    return list(
        await session.scalars(
            sa.select(line.match_id)
            .join(models.StatsMatch, models.StatsMatch.id == line.match_id)
            .where(
                models.StatsMatch.encounter_id == ids["encounter"],
                line.workspace_member_id == ids[member],
                line.entity_id.is_(None),
            )
            .order_by(line.match_id)
        )
    )


async def _unrank(session: AsyncSession, ids: dict[str, int], maps: list[int]) -> None:
    """Takes ``member``'s MVP placement out of ``maps``."""
    slot = await session.scalar(
        sa.select(models.StatDef.slot).where(models.StatDef.discipline == "overwatch", models.StatDef.code == IMPACT)
    )
    await session.execute(
        sa.text(
            "UPDATE stats.match_line SET values[:slot] = NULL "
            "WHERE workspace_member_id = :member AND entity_id IS NULL AND match_id = ANY(:maps)"
        ),
        {"slot": slot, "member": ids["member"], "maps": maps},
    )


def test_a_row_names_the_team_its_place_the_division_and_the_most_played_characters(stats_parity_database) -> None:
    contexts, _, ids = _contexts(stats_parity_database)

    home, away = contexts[ids["player"]], contexts[ids["player_away"]]
    # The seed's home team is second, the away team first.
    assert (home.team.id, home.team.name, home.placement) == (ids["team_home"], "P4 team_home", 2)
    assert (away.team.id, away.placement) == (ids["team_away"], 1)
    # The roster row's rank (3500), not the one the encounter's snapshot kept (2500).
    assert home.division == _division(3500) != _division(2500)
    assert home.character_ids == [ids["hero"], ids["hero_other"]]
    assert away.character_ids == [ids["hero_other"]]


def test_a_stand_in_is_listed_with_the_team_they_stood_in_for(stats_parity_database) -> None:
    async def rostered_elsewhere(session: AsyncSession, ids: dict[str, int]) -> None:
        """``player_removed``, whose maps are the home team's, is the away team's own player and a home substitute."""
        roster = models.Player
        own = await session.get_one(roster, ids["roster_tournament_member_removed"])
        own.team_id, own.rank = ids["team_away"], 1500
        # Older than their own row: the newest row must not win over the team's.
        substitute = await session.get_one(roster, ids["roster_tournament_member_event_only"])
        substitute.workspace_member_id, substitute.rank = ids["member_removed"], 4100
        assert substitute.is_substitution and substitute.id < own.id

    contexts, _, ids = _contexts(stats_parity_database, rostered_elsewhere)

    stand_in = contexts[ids["player_removed"]]
    assert stand_in.team.id == ids["team_home"]
    assert stand_in.placement == 2
    assert stand_in.division == _division(4100) != _division(1500)


def test_an_unranked_stand_in_does_not_borrow_the_division_of_their_own_team(stats_parity_database) -> None:
    async def unranked_on_the_team(session: AsyncSession, ids: dict[str, int]) -> None:
        own = await session.get_one(models.Player, ids["roster_tournament_member_removed"])
        own.team_id, own.rank = ids["team_away"], 1500
        substitute = await session.get_one(models.Player, ids["roster_tournament_member_event_only"])
        substitute.workspace_member_id, substitute.rank = ids["member_removed"], None

    contexts, _, ids = _contexts(stats_parity_database, unranked_on_the_team)

    assert contexts[ids["player_removed"]].team.id == ids["team_home"]
    assert contexts[ids["player_removed"]].division is None


def test_equal_maps_for_two_teams_go_to_the_one_played_for_last_not_uploaded_last(stats_parity_database) -> None:
    async def split_evenly(session: AsyncSession, ids: dict[str, int]) -> None:
        """Three maps for each team; the away team's logs, uploaded first, are of the later maps."""
        line, match = models.StatsMatchLine, models.StatsMatch
        maps = await _own_maps(session, ids, "member")
        await session.execute(
            sa.update(line)
            .where(line.workspace_member_id == ids["member"], line.match_id.in_(maps[:3]))
            .values(encounter_team_id=ids["encounter_team_away"])
            .execution_options(synchronize_session=False)
        )
        for position, match_id in enumerate(maps):
            await session.execute(
                sa.update(match)
                .where(match.id == match_id)
                .values(played_at=datetime(2026, 1, 10 - position, tzinfo=UTC))
                .execution_options(synchronize_session=False)
            )

    contexts, _, ids = _contexts(stats_parity_database, split_evenly)

    assert contexts[ids["player"]].team.id == ids["team_away"]


@pytest.mark.parametrize(
    ("later_team_map", "earlier_team_map", "days_apart"),
    [(0, 1, 1), (1, 0, 0)],
    ids=["played later", "played at once, later in the upload"],
)
def test_an_unranked_map_does_not_break_the_tie_of_ranked_ones(
    stats_parity_database, later_team_map: int, earlier_team_map: int, days_apart: int
) -> None:
    async def one_ranked_map_each(session: AsyncSession, ids: dict[str, int]) -> None:
        """One ranked map per team; the home team's was played first, and it has an unranked one, uploaded last."""
        line, match = models.StatsMatchLine, models.StatsMatch
        maps = await _own_maps(session, ids, "member")
        later, earlier, unranked = maps[later_team_map], maps[earlier_team_map], maps[2]
        mine = line.workspace_member_id == ids["member"]
        await session.execute(
            sa.delete(line).where(mine, line.match_id.in_(maps[3:])).execution_options(synchronize_session=False)
        )
        await session.execute(
            sa.update(line)
            .where(mine, line.match_id == later)
            .values(encounter_team_id=ids["encounter_team_away"])
            .execution_options(synchronize_session=False)
        )
        await _unrank(session, ids, [unranked])
        for match_id, day in ((earlier, 10), (later, 10 + days_apart), (unranked, 20)):
            await session.execute(
                sa.update(match)
                .where(match.id == match_id)
                .values(played_at=datetime(2026, 1, day, tzinfo=UTC))
                .execution_options(synchronize_session=False)
            )

    contexts, placed, ids = _contexts(stats_parity_database, one_ranked_map_each)

    assert placed[ids["player"]] == 2
    assert contexts[ids["player"]].team.id == ids["team_away"]


def test_the_swiss_start_rank_is_only_for_someone_on_no_roster(stats_parity_database) -> None:
    async def swiss_before_the_playoff(session: AsyncSession, ids: dict[str, int]) -> None:
        """Both started an individual Swiss at 1500; one is on the playoff roster without a rank, one on none."""
        rule_id = await session.scalar(
            sa.select(models.Encounter.scoring_rule_id).where(models.Encounter.id == ids["encounter"])
        )
        stage = models.Stage(
            tournament_id=ids["tournament"],
            name="Swiss",
            stage_type=enums.StageType.INDIVIDUAL_SWISS,
            order=1,
            scoring_rule_id=rule_id,
        )
        session.add(stage)
        await session.flush()
        session.add_all(
            models.PlayerStanding(
                tournament_id=ids["tournament"],
                stage_id=stage.id,
                workspace_member_id=ids[member],
                display_name=member,
                role="damage",
                start_rank=1500,
                rank=1500,
            )
            for member in ("member", "member_away")
        )
        (await session.get_one(models.Player, ids["roster_tournament_member"])).rank = None
        await session.execute(sa.delete(models.Player).where(models.Player.id == ids["roster_tournament_member_away"]))

    contexts, _, ids = _contexts(stats_parity_database, swiss_before_the_playoff)

    assert contexts[ids["player"]].division is None
    assert contexts[ids["player_away"]].division == _division(1500)


def test_a_match_bound_to_a_game_of_another_map_opens_no_list(stats_parity_database) -> None:
    """The flag and the list count the same matches: a bound game with no map yet counts, one of another map not."""
    url, ids = stats_parity_database
    tournaments = {key: ids[key] for key in ("tournament_career_1", "tournament_career_2", "tournament_career_3")}

    async def run() -> tuple[set[int], set[int]]:
        engine = create_async_engine(make_url(url).set(drivername="postgresql+asyncpg"))
        try:
            async with AsyncSession(engine, expire_on_commit=False) as session:
                game, match = models.EncounterGame, models.StatsMatch
                for career, map_id in ((1, ids["map_other"]), (2, None)):
                    game_id = ids[f"game_career_{career}"]
                    bound = await session.scalars(
                        sa.select(match.encounter_game_id).where(
                            match.encounter_id == ids[f"encounter_career_{career}"]
                        )
                    )
                    assert bound.all() == [game_id]
                    await session.execute(
                        sa.update(game)
                        .where(game.id == game_id)
                        .values(map_id=map_id)
                        .execution_options(synchronize_session=False)
                    )
                flagged = set(await session.scalars(ranked_tournament_ids(list(tournaments.values()))))
                listed = {
                    tournament_id
                    for tournament_id in tournaments.values()
                    if (await users.get_tournament_leaderboard(session, tournament_id, IMPACT)).entries
                }
                return flagged, listed
        finally:
            await engine.dispose()

    configure_test_cache()
    flagged, listed = asyncio.run(run())
    assert flagged == listed == {tournaments["tournament_career_2"], tournaments["tournament_career_3"]}


def test_a_history_row_says_whether_its_tournament_ranks_anybody(stats_parity_database) -> None:
    url, ids = stats_parity_database

    async def run() -> Any:
        engine = create_async_engine(make_url(url).set(drivername="postgresql+asyncpg"))
        try:
            async with AsyncSession(engine, expire_on_commit=False) as session:
                # Career 1 lost its logs; career 2 ranks only the other player; career 3 is running again.
                await session.execute(
                    sa.delete(models.StatsMatch)
                    .where(models.StatsMatch.encounter_id == ids["encounter_career_1"])
                    .execution_options(synchronize_session=False)
                )
                line = models.StatsMatchLine
                await session.execute(
                    sa.delete(line)
                    .where(
                        line.workspace_member_id == ids["member"],
                        line.match_id.in_(
                            sa.select(models.StatsMatch.id).where(
                                models.StatsMatch.encounter_id == ids["encounter_career_2"]
                            )
                        ),
                    )
                    .execution_options(synchronize_session=False)
                )
                await session.execute(
                    sa.update(models.Tournament)
                    .where(models.Tournament.id == ids["tournament_career_3"])
                    .values(is_finished=False)
                )
                return await unwrap(UserService.get_tournaments)(users, session, ids["player"], grid=DEFAULT_GRID)
        finally:
            await engine.dispose()

    configure_test_cache()
    flags = {row.id: (row.is_finished, row.has_player_stats) for row in asyncio.run(run()).results}
    assert [flags[ids[f"tournament_career_{i}"]] for i in (1, 2, 3)] == [(True, False), (True, True), (False, True)]


def test_a_player_who_changed_team_is_listed_with_the_one_of_their_ranked_maps(stats_parity_database) -> None:
    async def traded(session: AsyncSession, ids: dict[str, int]) -> None:
        """Two maps for the away team, four for the home one, of which only one ranked its players."""
        line = models.StatsMatchLine
        maps = await _own_maps(session, ids, "member")
        assert len(maps) == 6
        await session.execute(
            sa.update(line)
            .where(line.workspace_member_id == ids["member"], line.match_id.in_(maps[:2]))
            .values(encounter_team_id=ids["encounter_team_away"])
            .execution_options(synchronize_session=False)
        )
        await _unrank(session, ids, maps[3:])

    contexts, placed, ids = _contexts(stats_parity_database, traded)

    player = contexts[ids["player"]]
    assert (player.team.id, player.placement) == (ids["team_away"], 1)
    # The average is over both teams' maps, and one row stands for the player.
    assert placed[ids["player"]] == 3


def test_a_tournament_without_places_yet_has_none(stats_parity_database) -> None:
    async def still_running(session: AsyncSession, ids: dict[str, int]) -> None:
        # The table already ranks both teams: a provisional position is no final place.
        await session.execute(
            sa.update(models.Tournament).where(models.Tournament.id == ids["tournament"]).values(is_finished=False)
        )

    contexts, _, ids = _contexts(stats_parity_database, still_running)

    assert contexts, "the fixture tournament has nobody to list"
    assert {row.placement for row in contexts.values()} == {None}
    assert contexts[ids["player"]].team.id == ids["team_home"]


def test_a_player_without_a_team_a_rank_or_playtime_keeps_their_row(stats_parity_database) -> None:
    async def bare(session: AsyncSession, ids: dict[str, int]) -> None:
        line = models.StatsMatchLine
        await session.execute(
            sa.update(models.EncounterTeam)
            .where(models.EncounterTeam.id == ids["encounter_team_away"])
            .values(team_id=None)
        )
        await session.execute(sa.delete(models.Player).where(models.Player.id == ids["roster_tournament_member_away"]))
        await session.execute(
            sa.delete(line)
            .where(line.workspace_member_id == ids["member_away"], line.entity_id.is_not(None))
            .execution_options(synchronize_session=False)
        )

    contexts, placed, ids = _contexts(stats_parity_database, bare)

    assert contexts[ids["player_away"]].model_dump() == {
        "team": None,
        "placement": None,
        "division": None,
        "character_ids": [],
    }
    assert placed[ids["player_away"]] == 6
