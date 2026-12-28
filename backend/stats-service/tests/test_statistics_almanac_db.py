"""The /statistics almanac reads (players table, season, records, maps) and the kill-feed reads (moments, rivals) on real
PostgreSQL, one rolled-back transaction.

Every read is scoped to this test's own workspace, so the shared test database's other rows never leak in.
"""

from __future__ import annotations

import asyncio
import sys
import uuid
from datetime import UTC, datetime, timedelta
from inspect import unwrap
from unittest import IsolatedAsyncioTestCase

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.services.cache_generations import bump
from shared.services.user_cache import RECORDS_GENERATIONS
from shared.testing import create_test_async_engine, ensure_test_postgres
from src import schemas
from src.services.statistics.service import statistics
from src.services.user.service import UserService
from tests.encounter_seed import add_observed_game, seed_encounter, seed_scoring_rule

OW = "overwatch"
DAY = datetime(2025, 1, 1, tzinfo=UTC)


class StatisticsAlmanacTest(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = AsyncSession(self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint")
        self.tag = uuid.uuid4().hex[:10]
        self.ws = models.Workspace(slug=f"alm-{self.tag}", name=f"alm-{self.tag}", disciplines_enabled=[OW])
        self.session.add(self.ws)
        await self.session.flush()
        self.rule_id = await seed_scoring_rule(self.session, self.ws.id)
        self.members: dict[str, models.WorkspaceMember] = {}
        self.users: dict[str, models.User] = {}

    async def asyncTearDown(self) -> None:
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    # ---- seeding ----------------------------------------------------------------

    async def _member(self, key: str) -> models.WorkspaceMember:
        if key not in self.members:
            user = models.User(name=f"zz{self.tag}-{key}")
            self.session.add(user)
            await self.session.flush()
            member = models.WorkspaceMember(workspace_id=self.ws.id, player_id=user.id)
            self.session.add(member)
            await self.session.flush()
            self.users[key], self.members[key] = user, member
        return self.members[key]

    async def _tournament(self, label: str, start: datetime = DAY) -> models.Tournament:
        tournament = models.Tournament(
            workspace_id=self.ws.id,
            discipline=OW,
            name=f"{label} {self.tag}",
            slug=f"{label}-{self.tag}",
            status=enums.TournamentStatus.COMPLETED,
            is_finished=True,
            start_date=start,
            end_date=start + timedelta(days=1),
        )
        self.session.add(tournament)
        await self.session.flush()
        return tournament

    async def _team(self, tournament: models.Tournament, name: str, *roster: tuple[str, int | None]) -> models.Team:
        team = models.Team(tournament_id=tournament.id, name=f"{name} {self.tag}", balancer_name=name)
        self.session.add(team)
        await self.session.flush()
        for key, rank in roster:
            member = await self._member(key)
            self.session.add(
                models.Player(
                    tournament_id=tournament.id,
                    team_id=team.id,
                    workspace_member_id=member.id,
                    name=f"{key}{self.tag}",
                    rank=rank,
                    is_substitution=False,
                    is_newcomer=False,
                    is_newcomer_role=False,
                )
            )
        await self.session.flush()
        return team

    async def _series(
        self, tournament: models.Tournament, home: models.Team, away: models.Team, score: tuple[int, int], **columns
    ) -> models.Encounter:
        return await seed_encounter(
            self.session,
            tournament,
            self.rule_id,
            [(home, score[0]), (away, score[1])],
            name=f"{home.name} vs {away.name}",
            **columns,
        )

    async def _title(self, tournament: models.Tournament, team: models.Team) -> None:
        self.session.add(
            models.Standing(
                tournament_id=tournament.id, team_id=team.id, position=1, overall_position=1, matches=1, points=3.0
            )
        )
        members = await self.session.scalars(
            sa.select(models.Player.workspace_member_id).where(
                models.Player.team_id == team.id, models.Player.is_substitution.is_(False)
            )
        )
        self.session.add_all(
            models.ParticipantResult(
                tournament_id=tournament.id,
                workspace_member_id=member_id,
                final_team_id=team.id,
                placement=1,
                field_size=2,
            )
            for member_id in members
        )
        await self.session.flush()

    async def _duel(self, label: str, home: str, away: str, score: tuple[int, int], title: str | None) -> None:
        tournament = await self._tournament(label)
        teams = {key: await self._team(tournament, f"{label}{key}", (key, 1000)) for key in (home, away)}
        await self._series(tournament, teams[home], teams[away], score)
        if title is not None:
            await self._title(tournament, teams[title])

    async def _entity(self, kind: str, name: str, parent: models.CatalogEntity | None = None) -> models.CatalogEntity:
        entity = models.CatalogEntity(
            discipline=OW,
            kind=kind,
            slug=f"{name}-{self.tag}",
            name=f"{name} {self.tag}",
            parent_id=parent.id if parent is not None else None,
        )
        self.session.add(entity)
        await self.session.flush()
        return entity

    # ---- players ------------------------------------------------------------------

    async def _players(self, **query: object) -> list[schemas.PlayerLeaderboardRow]:
        page = await statistics.get_players(
            self.session, schemas.PlayerLeaderboardQueryParams(**query), discipline=OW, workspace_id=self.ws.id
        )
        self.assertEqual(page.total, len(page.results))
        return page.results

    async def _seed_players(self) -> None:
        # Titles a 2, b 1, c 1, d 0; tournaments a 4, b 3, c 2, d 1; maps a 5-5, b 4-3, c 3-3, d 1-2.
        await self._duel("t1", "a", "b", (2, 0), title="a")
        await self._duel("t2", "a", "c", (2, 1), title="a")
        await self._duel("t3", "a", "b", (0, 2), title="b")
        await self._duel("t4", "a", "c", (1, 2), title="c")
        await self._duel("t5", "d", "b", (1, 2), title=None)

    async def test_players_share_a_rank_on_a_tie_and_a_search_never_renumbers(self) -> None:
        await self._seed_players()
        self.users["b"].avatar_url = "https://cdn.test/b.png"
        await self.session.flush()
        rows = await self._players()
        expected = [(self.users[key].id, rank) for key, rank in zip("abcd", (1, 2, 2, 4), strict=True)]
        self.assertEqual([(row.id, row.rank) for row in rows], expected)
        self.assertEqual([row.avatar_url for row in rows], [None, "https://cdn.test/b.png", None, None])
        # Inside a shared rank the better win rate leads: b (4-3) before c (3-3).
        a, b, c, d = rows
        self.assertEqual((a.titles, a.tournaments, a.maps_won, a.maps_lost, a.winrate), (2, 4, 5, 5, 0.5))
        self.assertAlmostEqual(b.winrate, 4 / 7)
        self.assertEqual([row.low_sample for row in rows], [False, True, True, True])

        (found,) = await self._players(query=f"{self.tag}-D")
        self.assertEqual((found.id, found.rank, found.titles), (self.users["d"].id, 4, 0))

    async def test_the_winrate_sort_ranks_only_players_above_the_low_sample_threshold(self) -> None:
        await self._seed_players()
        (only,) = await self._players(sort="winrate")
        self.assertEqual((only.id, only.rank, only.low_sample), (self.users["a"].id, 1, False))
        # The other sorts keep the low-sample players.
        self.assertEqual(len(await self._players(sort="tournaments", order="asc")), 4)

    # ---- season -------------------------------------------------------------------

    async def _place(self, tournament: models.Tournament, team: models.Team, place: int, field_size: int) -> None:
        members = await self.session.scalars(
            sa.select(models.Player.workspace_member_id).where(models.Player.team_id == team.id)
        )
        self.session.add_all(
            models.ParticipantResult(
                tournament_id=tournament.id,
                workspace_member_id=member_id,
                final_team_id=team.id,
                placement=place,
                field_size=field_size,
            )
            for member_id in members
        )
        await self.session.flush()

    async def _season(self, *, discipline: str | None = OW, **query: object) -> schemas.SeasonResponse:
        await bump(*RECORDS_GENERATIONS)  # the seed bypasses the writers that move them
        return await statistics.get_season(
            self.session, schemas.SeasonQueryParams(**query), discipline=discipline, workspace_id=self.ws.id
        )

    async def test_a_season_counts_the_places_of_its_public_team_tournaments(self) -> None:
        async def pair(label: str, start: datetime, field_size: int = 10, **columns: object) -> models.Tournament:
            """``a`` and ``b`` win over ``c`` and ``d``."""
            tournament = await self._tournament(label, start)
            for name, value in columns.items():
                setattr(tournament, name, value)
            await self._place(tournament, await self._team(tournament, "W", ("a", 1), ("b", 1)), 1, field_size)
            await self._place(tournament, await self._team(tournament, "L", ("c", 1), ("d", 1)), 2, field_size)
            return tournament

        self.assertEqual((await self._season()).model_dump(include={"year", "years"}), {"year": 2026, "years": []})
        # Ends on 1 January: the season of its end, not of its start.
        eve = await pair("eve", datetime(2025, 12, 31, tzinfo=UTC), 20)
        await pair("old", DAY)
        await pair("hidden", datetime(2026, 2, 1, tzinfo=UTC), is_hidden=True)
        await pair("reopened", datetime(2026, 2, 1, tzinfo=UTC), is_finished=False)
        await pair("lol", datetime(2026, 2, 1, tzinfo=UTC), discipline="lol")
        extra = await self._tournament("extra", datetime(2026, 3, 1, tzinfo=UTC))
        extra.end_date = None
        # A solo entry and a team left with one player by its substitute earn nothing.
        solo = await self._team(extra, "S", ("a", 1))
        stand_in = await self._team(extra, "R", ("b", 1), ("e", 1))
        await self.session.execute(
            sa.update(models.Player)
            .where(models.Player.workspace_member_id == self.members["e"].id)
            .values(is_substitution=True)
        )
        trio = await self._team(extra, "T", ("c", 1), ("f", 1))
        for place, team in enumerate((solo, stand_in, trio), 1):
            await self._place(extra, team, place, 10)

        self.users["c"].avatar_url = "https://cdn.test/c.png"
        await self.session.flush()
        season = await self._season()
        self.assertEqual([row.avatar_url for row in season.results[:2]], ["https://cdn.test/c.png", None])
        ids = {key: user.id for key, user in self.users.items()}
        self.assertEqual((season.year, season.years, season.total), (2026, [2026], 5))
        self.assertEqual(
            [(row.rank, row.id, row.points, row.tournaments, row.titles, row.podiums) for row in season.results],
            [
                (1, ids["c"], 155, 2, 0, 2),
                (2, ids["a"], 150, 1, 1, 1),
                (2, ids["b"], 150, 1, 1, 1),
                (4, ids["d"], 105, 1, 0, 1),
                (5, ids["f"], 50, 1, 0, 1),
            ],
        )
        self.assertEqual(
            season.results[1].counted[0].model_dump(),
            {
                "tournament_id": eve.id,
                "tournament_name": eve.name,
                "tournament_slug": eve.slug,
                "placement": 1,
                "field_size": 20,
                "points": 150,
            },
        )

        found = await self._season(query=f"{self.tag}-D ")
        self.assertEqual([(row.id, row.rank, found.total) for row in found.results], [(ids["d"], 4, 1)])
        second = await self._season(page=2, per_page=2)
        self.assertEqual([row.id for row in second.results], [ids["b"], ids["d"]])
        # Every game: the other game's tournament counts too.
        self.assertEqual((await self._season(discipline=None, query=f"{self.tag}-a")).results[0].points, 250)
        # A year without results shows the latest season that has them.
        self.assertEqual(
            (await self._season(year=2027)).model_dump(include={"year", "total"}), {"year": 2026, "total": 5}
        )
        with self.assertRaises(ValueError):
            schemas.SeasonQueryParams(year=2025)

    async def test_a_seasons_field_is_the_teams_that_played(self) -> None:
        tournament = await self._tournament("noshow", datetime(2026, 3, 1, tzinfo=UTC))
        for place, roster in enumerate((("a", "b"), ("c", "d")), 1):
            team = await self._team(tournament, f"N{place}", *((key, 1) for key in roster))
            await self._place(tournament, team, place, 21)
            self.session.add(
                models.Standing(tournament_id=tournament.id, team_id=team.id, position=place, matches=1, points=0.0)
            )
        # A seed that never played holds an empty row in the table.
        absent = await self._team(tournament, "N3", ("e", 1), ("f", 1))
        self.session.add(
            models.Standing(tournament_id=tournament.id, team_id=absent.id, position=3, matches=0, points=0.0)
        )
        await self.session.flush()
        # Two accounts of one person, merged, leave two rows of one member in the team.
        winner = await self.session.scalar(
            sa.select(models.Player).where(
                models.Player.tournament_id == tournament.id,
                models.Player.workspace_member_id == self.members["a"].id,
            )
        )
        self.session.add(
            models.Player(
                tournament_id=tournament.id,
                team_id=winner.team_id,
                workspace_member_id=winner.workspace_member_id,
                name=f"a2{self.tag}",
                is_substitution=False,
                is_newcomer=False,
                is_newcomer_role=False,
            )
        )
        await self.session.flush()

        (counted,) = (await self._season()).results[0].counted
        self.assertEqual((counted.placement, counted.field_size, counted.points), (1, 2, 50))

    # ---- kill feed ----------------------------------------------------------------

    async def _kill_feed(
        self, tournament: models.Tournament, position: int, feed: list[tuple[float, str | None, str | None]]
    ) -> models.StatsMatch:
        """A parsed map of ``x``+``y`` against ``p``..``s`` with its kills as ``(time, killer, victim)``."""
        home = await self._team(tournament, f"H{position}", ("x", 1), ("y", 1))
        away = await self._team(tournament, f"A{position}", *((key, 1) for key in "pqrs"))
        encounter = await self._series(tournament, home, away, (1, 0))
        arena = await self._entity("map", f"arena{tournament.id}-{position}")
        hero = await self._entity("character", f"hero{tournament.id}-{position}")
        members = {key: self.members[key].id for key in "xypqrs"}
        await self.session.run_sync(
            add_observed_game,
            encounter_id=encounter.id,
            map_entity_id=arena.id,
            position=position,
            duration_s=600,
            scores=(1, 0),
            observations=[
                (member, 1 if key in "xy" else 2, None, enums.LogStatsName.Eliminations, 1)
                for key, member in members.items()
            ],
        )
        match = await self.session.scalar(
            sa.select(models.StatsMatch).where(models.StatsMatch.encounter_id == encounter.id)
        )
        seats = (
            await self.session.scalars(
                sa.select(models.EncounterTeam.id)
                .where(models.EncounterTeam.encounter_id == encounter.id)
                .order_by(models.EncounterTeam.slot)
            )
        ).all()
        kill = await self.session.scalar(
            sa.select(models.EventType.id).where(models.EventType.discipline == OW, models.EventType.code == "kill")
        )

        def side(key: str | None) -> tuple[int | None, int | None]:
            return (None, None) if key is None else (members[key], seats[0 if key in "xy" else 1])

        for t, killer, victim in feed:
            (actor, actor_team), (target, target_team) = side(killer), side(victim)
            self.session.add(
                models.StatsEvent(
                    match_id=match.id,
                    segment=2,
                    t=t,
                    type_id=kill,
                    actor_member_id=actor,
                    actor_team_id=actor_team,
                    target_member_id=target,
                    target_team_id=target_team,
                    entity_id=hero.id,
                )
            )
        await self.session.flush()
        return match

    async def test_a_tournaments_moments_name_the_player_the_teams_and_the_map(self) -> None:
        tournament = await self._tournament("moments")
        # The unknown victim and the unknown killer never help a burst.
        match = await self._kill_feed(
            tournament,
            3,
            [(1, "x", "p"), (2, "x", "q"), (3, "x", "r"), (4.5, "x", "s"), (5, "y", None), (6, None, "p")],
        )
        # Another tournament's kills stay there.
        await self._kill_feed(
            await self._tournament("other"), 1, [(1, "x", "p"), (2, "x", "q"), (3, "x", "r"), (4, "x", "s")]
        )

        read = await unwrap(UserService.get_tournament_moments)(UserService.of(OW), self.session, tournament.id)
        (moment,) = read.moments
        self.assertEqual(
            (moment.match_id, moment.encounter_id, moment.map_index, moment.round), (match.id, match.encounter_id, 3, 2)
        )
        self.assertEqual((moment.t, moment.duration_s, moment.kills), (1, 3.5, 4))
        self.assertEqual(moment.player.user_id, self.users["x"].id)
        self.assertEqual(moment.player.display.canonical, self.users["x"].name)
        self.assertEqual((moment.team.name, moment.opponent.name), (f"H3 {self.tag}", f"A3 {self.tag}"))
        self.assertIsNotNone(moment.team.id)
        self.assertTrue(moment.character.name.startswith("hero"))
        self.assertEqual(moment.map.id, match.map_entity_id)

    async def test_rivals_are_the_enemies_of_the_most_mutual_kills_in_scope(self) -> None:
        self.users["z"] = models.User(name=f"zz{self.tag}-z")
        self.session.add(self.users["z"])
        first, second = await self._tournament("r1"), await self._tournament("r2")
        await self._kill_feed(
            first,
            1,
            # A friendly kill, a suicide, an unknown killer and a teammate's duel are nobody's rivalry with x.
            [(1, "x", "p"), (2, "p", "x"), (3, "x", "q"), (4, "x", "y"), (5, "x", "x"), (6, None, "x"), (7, "y", "r")],
        )
        await self._kill_feed(second, 1, [(1, "q", "x"), (2, "q", "x"), (3, "s", "x")])
        await self._kill_feed(await self._tournament("silent"), 1, [])
        hidden = await self._tournament("backstage")
        hidden.is_hidden = True
        await self._kill_feed(hidden, 1, [(1, "x", "s"), (2, "x", "s"), (3, "x", "s")])
        users = UserService.of(OW)

        async def rivals(key: str = "x", limit: int = 6, workspace_id: int | None = self.ws.id) -> schemas.UserRivals:
            return await unwrap(UserService.get_rivals)(
                users, self.session, self.users[key].id, limit=limit, workspace_id=workspace_id
            )

        read = await rivals()
        ids = {key: user.id for key, user in self.users.items()}
        self.assertEqual(read.maps, 2)
        self.assertEqual(
            [(rival.user_id, rival.maps, rival.kills, rival.deaths) for rival in read.results],
            [(ids["q"], 2, 1, 2), (ids["p"], 2, 1, 1), (ids["s"], 2, 0, 1)],
        )
        self.assertEqual(read.results[0].display.canonical, self.users["q"].name)
        self.assertEqual([rival.user_id for rival in (await rivals(limit=1)).results], [ids["q"]])
        self.assertEqual(await rivals(workspace_id=None), read)
        # Another workspace, and a player without parsed maps.
        nothing = schemas.UserRivals(maps=0, results=[])
        self.assertEqual(await rivals(workspace_id=0), nothing)
        self.assertEqual(await rivals("z"), nothing)

    # ---- records ------------------------------------------------------------------

    async def _records(self, discipline: str | None = OW) -> dict[str, schemas.StatRecord]:
        await bump(*RECORDS_GENERATIONS)  # the seed bypasses the writers that move them
        result = await statistics.get_records(self.session, discipline=discipline, workspace_id=self.ws.id)
        return {record.code: record for record in result.records}

    async def test_upsets_and_underdogs_compare_sr_only_within_their_own_tournament(self) -> None:
        # Low scale: A (100) beats B (200) -- half the loser's SR.
        low = await self._tournament("low", DAY)
        a = await self._team(low, "A", ("u1", 100), ("u2", 100))
        b = await self._team(low, "B", ("u3", 200), ("u4", 200))
        upset = await self._series(low, a, b, (2, 1))
        await self._title(low, b)
        # High scale: C (2000) beats D (3000) -- a bigger gap, a smaller share -- and wins the title as the weakest
        # of three rated rosters. F has an unranked player: no average, so its "upset" of D never counts.
        high = await self._tournament("high", DAY + timedelta(days=30))
        c = await self._team(high, "C", ("u5", 2000), ("u6", 2000))
        d = await self._team(high, "D", ("u7", 3000), ("u8", 3000))
        await self._team(high, "E", ("u9", 2500), ("u10", 2500))
        f = await self._team(high, "F", ("u11", None), ("u12", 100))
        await self._series(high, c, d, (2, 0))
        await self._series(high, f, d, (2, 0))
        await self._title(high, c)

        records = await self._records()
        biggest = records["biggest_upset"]
        self.assertEqual((biggest.team.id, biggest.opponent.id, biggest.tournament.id), (a.id, b.id, low.id))
        self.assertEqual(
            (biggest.value, biggest.relative, biggest.score, biggest.encounter_id), (100, 0.5, (2, 1), upset.id)
        )
        underdog = records["underdog_champion"]
        self.assertEqual((underdog.team.id, underdog.value, underdog.of_total), (c.id, 3, 3))

    async def test_a_loss_ends_a_win_streak_across_tournaments(self) -> None:
        first = await self._tournament("s1", DAY)
        second = await self._tournament("s2", DAY + timedelta(days=7))
        mine = await self._team(first, "S", ("s", 1000))
        rival = await self._team(first, "O", ("o", 1000))
        for hour, score in enumerate([(2, 0), (2, 0), (0, 2), (2, 0)]):
            await self._series(first, mine, rival, score, ended_at=DAY + timedelta(hours=hour))
        mine_again = await self._team(second, "S2", ("s", 1000))
        rival_again = await self._team(second, "O2", ("o2", 1000))
        late = DAY + timedelta(days=7)
        for hour in range(2):
            await self._series(second, mine_again, rival_again, (2, 1), ended_at=late + timedelta(hours=hour))

        streak = (await self._records(None))["win_streak"]
        self.assertEqual((streak.player.id, streak.value), (self.users["s"].id, 3))
        self.assertEqual((streak.started_at, streak.ended_at), (DAY + timedelta(hours=3), late + timedelta(hours=1)))

    async def test_a_record_without_data_is_omitted(self) -> None:
        self.assertEqual(await self._records(), {})
        tournament = await self._tournament("plain")
        strong = await self._team(tournament, "Strong", ("p", 2000))
        weak = await self._team(tournament, "Weak", ("q", 1000))
        await self._series(tournament, strong, weak, (2, 0))
        # No upset, title, final or parsed log: only the streak has data, in either game scope.
        self.assertEqual(list(await self._records()), ["win_streak"])
        self.assertEqual(list(await self._records(None)), ["win_streak"])

    async def test_map_records_take_the_best_public_total_and_the_newest_map_on_a_tie(self) -> None:
        stat = enums.LogStatsName
        arena = await self._entity("map", "arena", await self._entity("mode", "mode"))
        hero = await self._entity("character", "hero")
        hidden = await self._tournament("hidden")
        hidden.is_hidden = True

        async def play(tournament: models.Tournament, label: str, *observations: tuple) -> int:
            home = await self._team(tournament, f"{label}H", ("x", 1000))
            away = await self._team(tournament, f"{label}A", ("y", 1000))
            encounter = await self._series(tournament, home, away, (1, 0))
            members = {key: (await self._member(key)).id for key in "xy"}
            await self.session.run_sync(
                add_observed_game,
                encounter_id=encounter.id,
                map_entity_id=arena.id,
                position=1,
                duration_s=600,
                scores=(1, 0),
                observations=[
                    (members[key], 1 if key == "x" else 2, entity, code, value)
                    for key, entity, code, value in observations
                ],
            )
            return encounter.id

        old = await play(
            await self._tournament("old"),
            "o",
            ("x", None, stat.Eliminations, 30),
            ("x", None, stat.HealingDealt, 500),
            ("x", None, stat.ImpactRank, 1),
            ("y", None, stat.ImpactRank, 2),
        )
        new = await play(
            await self._tournament("new"),
            "n",
            ("x", None, stat.Eliminations, 10),
            ("y", None, stat.Eliminations, 30),
            ("y", hero.id, stat.Eliminations, 99),
            ("x", None, stat.ImpactRank, 1),
        )
        await play(hidden, "h", ("y", None, stat.Eliminations, 1000), ("y", None, stat.ImpactRank, 1))

        records = await self._records()
        found = {
            code: (records[code].value, records[code].player.id, records[code].encounter_id)
            for code in ("eliminations", "healing", "most_mvps")
        }
        x, y = self.users["x"].id, self.users["y"].id
        self.assertEqual(found, {"eliminations": (30, y, new), "healing": (500, x, old), "most_mvps": (2, x, None)})
        # Nobody was observed doing these: no record, never a zero.
        self.assertTrue({"hero_damage", "damage_blocked", "solo_kills"}.isdisjoint(records))

    # ---- maps ---------------------------------------------------------------------

    async def test_maps_count_official_games_else_parsed_maps_and_average_parsed_lengths(self) -> None:
        mode_x, mode_y = await self._entity("mode", "mx"), await self._entity("mode", "my")
        m1, m2 = await self._entity("map", "m1", mode_x), await self._entity("map", "m2", mode_x)
        m3, m4 = await self._entity("map", "m3", mode_y), await self._entity("map", "m4")
        tournament = await self._tournament("maps")
        home = await self._team(tournament, "H", ("h", 1000))
        away = await self._team(tournament, "W", ("w", 1000))

        def game(encounter: models.Encounter, position: int, entity: models.CatalogEntity) -> models.EncounterGame:
            return models.EncounterGame(
                encounter_id=encounter.id,
                position=position,
                map_id=entity.id,
                mode_id=entity.parent_id,
                state=enums.EncounterGameState.CONFIRMED,
                result_source=enums.EncounterGameResultSource.ADMIN,
                confirmed_at=DAY,
            )

        def parsed(encounter: models.Encounter, entity: models.CatalogEntity, seconds: float) -> models.StatsMatch:
            return models.StatsMatch(
                workspace_id=self.ws.id,
                discipline=OW,
                encounter_id=encounter.id,
                map_entity_id=entity.id,
                mode_entity_id=entity.parent_id,
                duration_s=seconds,
            )

        # Official games: M1, M1, M2. Its parsed M1 map is only a length, never a second count.
        official = await self._series(tournament, home, away, (2, 1))
        # No game rows (imported history): its parsed maps are the games.
        imported = await self._series(tournament, home, away, (2, 1))
        # An unfinished series counts nothing.
        live = await self._series(tournament, home, away, (0, 0), completed=False)
        self.session.add_all([game(official, 1, m1), game(official, 2, m1), game(official, 3, m2), game(live, 1, m3)])
        self.session.add_all(
            [
                parsed(official, m1, 600),
                parsed(imported, m2, 300),
                parsed(imported, m3, 900),
                parsed(imported, m4, 100),
            ]
        )
        await self.session.flush()

        result = await statistics.get_maps(self.session, discipline=OW, workspace_id=self.ws.id)
        self.assertEqual(result.total_games, 6)
        shape = [
            (
                mode.mode.id if mode.mode else None,
                mode.games,
                [(row.map.id, row.games, row.share, row.avg_duration_s) for row in mode.maps],
            )
            for mode in result.modes
        ]
        self.assertEqual(
            shape,
            [
                (mode_x.id, 4, [(m1.id, 2, 0.5, 600), (m2.id, 2, 0.5, 300)]),
                (mode_y.id, 1, [(m3.id, 1, 1.0, 900)]),
                (None, 1, [(m4.id, 1, 1.0, 100)]),
            ],
        )
