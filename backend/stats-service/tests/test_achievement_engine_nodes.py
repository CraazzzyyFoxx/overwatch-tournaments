"""Phase 2 node-math regressions for achievement executors.

Uses the SQLite fixture from ``test_scrim_achievement_isolation``.
"""

from __future__ import annotations

import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest import TestCase

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
STATS_SERVICE_ROOT = REPO_BACKEND_ROOT / "stats-service"

for candidate in (str(REPO_BACKEND_ROOT), str(STATS_SERVICE_ROOT), str(Path(__file__).resolve().parent)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

import test_scrim_achievement_isolation as _scrim  # noqa: E402
from test_scrim_achievement_isolation import (  # noqa: E402
    LATER_TOURNAMENT_ID,
    REAL_AWAY_USER,
    REAL_HOME_USER,
    REAL_TOURNAMENT_ID,
    WORKSPACE_ID,
    _EngineTestCase,
)

from shared.core.enums import EncounterStatus, LogStatsName, StageType  # noqa: E402
from shared.disciplines.overwatch.achievements.catalog import RULES  # noqa: E402
from shared.division_grid import DivisionGrid, DivisionTier  # noqa: E402
from shared.domain.achievements.validation import (  # noqa: E402
    requires_normalized_divisions,
    validate_condition_tree,
)

evaluator = _scrim.evaluator
eval_context = _scrim.eval_context
models = _scrim.models
enums = _scrim.enums

USER_C = 104
USER_D = 105
USER_E = 106

CLIMB_GRID = DivisionGrid(
    version_id=1,
    tiers=(
        DivisionTier(id=3, slug="d21", number=21, name="21", rank_min=2000, rank_max=None, icon_url="x"),
        DivisionTier(id=2, slug="d11", number=11, name="11", rank_min=1000, rank_max=1999, icon_url="x"),
        DivisionTier(id=1, slug="d1", number=1, name="1", rank_min=0, rank_max=999, icon_url="x"),
    ),
)


class _NodeFixture(_scrim._Fixture):
    def stage(self, tournament_id: int, *, name: str, stage_type: object, order: int) -> int:
        stage_id = self._id()
        self.insert(
            models.Stage.__table__,
            id=stage_id,
            scoring_rule_id=1,
            tournament_id=tournament_id,
            name=name,
            stage_type=stage_type,
            order=order,
            max_rounds=1,
        )
        # Every scenario here is a played-out tournament.
        self.insert(
            models.FlowNode.__table__,
            tournament_id=tournament_id,
            kind="stage",
            name=name,
            status="completed",
            stage_id=stage_id,
        )
        return stage_id

    def standing(
        self,
        tournament_id: int,
        team_id: int,
        *,
        overall_position: int = 1,
        stage_id: int | None = None,
        buchholz: float | None = None,
    ) -> None:
        self.insert(
            models.Standing.__table__,
            id=self._id(),
            tournament_id=tournament_id,
            team_id=team_id,
            stage_id=stage_id,
            position=overall_position,
            overall_position=overall_position,
            matches=1,
            win=1 if overall_position == 1 else 0,
            draw=0,
            lose=0 if overall_position == 1 else 1,
            points=1.0,
            buchholz=buchholz,
        )

    def statistics(
        self,
        match_id: int,
        user_id: int,
        team_id: int,
        name: object,
        value: float,
        *,
        round_no: int = 0,
        hero_id: int | None = None,
    ) -> None:
        self.fact(match_id, user_id, team_id, name, value, segment=round_no, entity_id=hero_id)


class _NodeCase(_EngineTestCase):
    def setUp(self) -> None:
        self.db = _NodeFixture()

    async def context(self, tournament_id: int | None, *, grid=None):  # noqa: ANN001, ANN201
        if grid is None:
            grid = await _scrim.overwatch_grid(self.db.shim)
        tournament = self.db.session.get(models.Tournament, tournament_id) if tournament_id else None
        return eval_context.EvalContext(
            workspace_id=WORKSPACE_ID,
            discipline="overwatch",
            tournament=tournament,
            grid=grid,
            normalizer=None,
        )


class LogStatRankTests(_NodeCase):
    async def test_accuracy_ranks_by_hits_over_shots_not_rate_over_time(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Logs", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        home = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        away = self.db.team(REAL_TOURNAMENT_ID, "away", captain_id=REAL_AWAY_USER)
        self.db.player(REAL_TOURNAMENT_ID, home, self.db.member(REAL_HOME_USER), name="accurate")
        self.db.player(REAL_TOURNAMENT_ID, away, self.db.member(REAL_AWAY_USER), name="brief")
        encounter = self.db.encounter(REAL_TOURNAMENT_ID, home, away)
        match_id = self.db.match(encounter, home, away)
        self.db.statistics(match_id, REAL_HOME_USER, home, LogStatsName.CriticalHits, 90)
        self.db.statistics(match_id, REAL_HOME_USER, home, LogStatsName.ShotsFired, 100)
        self.db.statistics(match_id, REAL_HOME_USER, home, LogStatsName.CriticalHitAccuracy, 90)
        self.db.statistics(match_id, REAL_HOME_USER, home, LogStatsName.HeroTimePlayed, 600)
        self.db.statistics(match_id, REAL_AWAY_USER, away, LogStatsName.CriticalHits, 8)
        self.db.statistics(match_id, REAL_AWAY_USER, away, LogStatsName.ShotsFired, 10)
        self.db.statistics(match_id, REAL_AWAY_USER, away, LogStatsName.CriticalHitAccuracy, 80)
        self.db.statistics(match_id, REAL_AWAY_USER, away, LogStatsName.HeroTimePlayed, 60)
        self.db.session.commit()

        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "log_stat_rank", "params": {"stat": "CriticalHitAccuracy"}},
            await self.context(REAL_TOURNAMENT_ID),
        )
        self.assertEqual({(REAL_HOME_USER, REAL_TOURNAMENT_ID)}, result)


class EncounterFinalTests(_NodeCase):
    async def test_final_score_keeps_stage_identity(self) -> None:
        self.db.tournament(
            REAL_TOURNAMENT_ID, name="Two stages", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC)
        )
        stage1 = self.db.stage(REAL_TOURNAMENT_ID, name="groups", stage_type=StageType.SINGLE_ELIMINATION, order=1)
        stage2 = self.db.stage(REAL_TOURNAMENT_ID, name="playoffs", stage_type=StageType.SINGLE_ELIMINATION, order=2)
        team_a = self.db.team(REAL_TOURNAMENT_ID, "A", captain_id=REAL_HOME_USER)
        team_b = self.db.team(REAL_TOURNAMENT_ID, "B", captain_id=REAL_AWAY_USER)
        team_c = self.db.team(REAL_TOURNAMENT_ID, "C", captain_id=USER_C)
        team_d = self.db.team(REAL_TOURNAMENT_ID, "D", captain_id=USER_D)
        self.db.player(REAL_TOURNAMENT_ID, team_a, self.db.member(REAL_HOME_USER), name="A")
        self.db.player(REAL_TOURNAMENT_ID, team_b, self.db.member(REAL_AWAY_USER), name="B")
        self.db.player(REAL_TOURNAMENT_ID, team_c, self.db.member(USER_C), name="C")
        self.db.player(REAL_TOURNAMENT_ID, team_d, self.db.member(USER_D), name="D")
        self.db.encounter(REAL_TOURNAMENT_ID, team_a, team_c, stage_id=stage1, round_no=1)
        self.db.encounter(REAL_TOURNAMENT_ID, team_b, team_d, stage_id=stage2, round_no=1)
        self.db.session.commit()

        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "encounter_score", "params": {"round_type": "final", "side": "winner", "scores": [[2, 1]]}},
            await self.context(REAL_TOURNAMENT_ID),
        )
        self.assertEqual({(REAL_AWAY_USER, REAL_TOURNAMENT_ID)}, result)


class ConsecutiveStreakTests(_NodeCase):
    async def test_duplicate_standings_do_not_fake_a_win_streak(self) -> None:
        # Two elimination-win rows in ONE tournament must not look like a 2-win streak.
        self.db.tournament(REAL_TOURNAMENT_ID, name="T1", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        home = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        away = self.db.team(REAL_TOURNAMENT_ID, "away", captain_id=REAL_AWAY_USER)
        self.db.player(REAL_TOURNAMENT_ID, home, self.db.member(REAL_HOME_USER), name="home")
        self.db.player(REAL_TOURNAMENT_ID, away, self.db.member(REAL_AWAY_USER), name="away")
        self.db.standing(REAL_TOURNAMENT_ID, home, overall_position=1)
        self.db.standing(REAL_TOURNAMENT_ID, home, overall_position=1)
        self.db.placement(REAL_TOURNAMENT_ID, home, 1)
        self.db.session.commit()

        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "consecutive", "params": {"metric": "win", "min_streak": 2}},
            await self.context(None),
        )
        self.assertEqual(set(), result)


def _catalog_tree(slug: str) -> dict:
    return next(rule.condition_tree for rule in RULES if rule.slug == slug)


class PlayedOnlyStreakTests(_NodeCase):
    """``played_only``: the streak runs over the tournaments the player played."""

    def _season(self, *places: int | str | None) -> None:
        """One tournament a week. A number is the player's place; None: they skipped it; "live": still being played;
        "one_day": 9th in a tournament with groups only."""
        for tournament_id, place in enumerate(places, start=1):
            start = datetime(2026, 1, 1, tzinfo=UTC) + timedelta(weeks=tournament_id)
            self.db.tournament(tournament_id, name=f"T{tournament_id}", is_hidden=False, start=start)
            team = self.db.team(tournament_id, "team", captain_id=None)
            user = USER_C if place is None else REAL_HOME_USER
            self.db.player(tournament_id, team, self.db.member(user), name="player")
            groups = self.db.stage(tournament_id, name="groups", stage_type=StageType.ROUND_ROBIN, order=1)
            self.db.standing(tournament_id, team, overall_position=9, stage_id=groups, buchholz=1.0)
            if place != "one_day":
                playoff = self.db.stage(tournament_id, name="playoff", stage_type=StageType.DOUBLE_ELIMINATION, order=2)
                finalist = self.db.team(tournament_id, "finalist", captain_id=None)
                self.db.standing(tournament_id, finalist, overall_position=1, stage_id=playoff)
            if place != "live":
                self.db.placement(tournament_id, team, place if isinstance(place, int) else 9)
        self.db.session.commit()

    async def _earned(self, tree: dict) -> bool:
        return (REAL_HOME_USER,) in await evaluator.evaluate(self.db.shim, tree, await self.context(None))

    async def test_a_skipped_tournament_breaks_the_streak_only_without_the_param(self) -> None:
        self._season(1, None, 1)
        params = {"metric": "win", "min_streak": 2}
        self.assertFalse(await self._earned({"type": "consecutive", "params": params}))
        self.assertFalse(await self._earned({"type": "consecutive", "params": {**params, "played_only": False}}))
        self.assertTrue(await self._earned({"type": "consecutive", "params": {**params, "played_only": True}}))

    async def test_a_played_tournament_that_was_not_won_still_breaks_the_streak(self) -> None:
        self._season(1, 2, 1)
        params = {"metric": "win", "min_streak": 2, "played_only": True}
        self.assertFalse(await self._earned({"type": "consecutive", "params": params}))

    async def test_weak_aura_needs_fifteen(self) -> None:
        # Skipped, unfinished and one-day tournaments are neither the 15th nor a break.
        self._season(*[9] * 7, None, "one_day", *[7] * 7, "live")
        self.assertFalse(await self._earned(_catalog_tree("weak-aura")))

    async def test_weak_aura_is_earned_across_skipped_and_one_day_tournaments(self) -> None:
        self._season(*[9] * 7, None, "one_day", *[7] * 8)
        self.assertTrue(await self._earned(_catalog_tree("weak-aura")))

    async def test_reaching_day_two_resets_weak_aura(self) -> None:
        self._season(*[9] * 7, 6, *[9] * 8)
        self.assertFalse(await self._earned(_catalog_tree("weak-aura")))

    def test_the_param_is_a_boolean(self) -> None:
        tree = {"type": "consecutive", "params": {"metric": "win", "min_streak": 2, "played_only": "false"}}
        self.assertEqual(
            ["root.params.played_only: must be true or false"], validate_condition_tree(tree, discipline="overwatch")
        )


class BrainsOverBrawnTests(_NodeCase):
    async def _winners(self, *, teammate_place: int) -> set:
        """Home wins; its captain is 5th by impact and the teammate takes ``teammate_place``."""
        self.db.tournament(REAL_TOURNAMENT_ID, name="Map", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        home = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        away = self.db.team(REAL_TOURNAMENT_ID, "away", captain_id=REAL_AWAY_USER)
        rosters = {home: (REAL_HOME_USER, USER_C), away: (REAL_AWAY_USER, USER_D, USER_E)}
        for team, users in rosters.items():
            for user in users:
                self.db.player(REAL_TOURNAMENT_ID, team, self.db.member(user), name=f"p{user}")
        match_id = self.db.match(self.db.encounter(REAL_TOURNAMENT_ID, home, away), home, away)
        away_places = [place for place in (1, 2, 3, 4) if place != teammate_place]
        self.db.statistics(match_id, REAL_HOME_USER, home, LogStatsName.ImpactRank, 5)
        self.db.statistics(match_id, USER_C, home, LogStatsName.ImpactRank, teammate_place)
        for user, place in zip(rosters[away], away_places, strict=True):
            self.db.statistics(match_id, user, away, LogStatsName.ImpactRank, place)
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim, _catalog_tree("brains-over-brawn"), await self.context(REAL_TOURNAMENT_ID)
        )
        return {key[0] for key in result}

    async def test_the_whole_team_earns_it_when_nobody_is_in_the_top_three(self) -> None:
        self.assertEqual({REAL_HOME_USER, USER_C}, await self._winners(teammate_place=4))

    async def test_one_teammate_in_third_place_denies_it_to_the_team(self) -> None:
        self.assertEqual(set(), await self._winners(teammate_place=3))


class TeamPlayersMatchTests(_NodeCase):
    async def test_or_player_div_and_role_does_not_raise(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Roster", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        team = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        self.db.player(REAL_TOURNAMENT_ID, team, self.db.member(REAL_HOME_USER), name="home")
        self.db.session.commit()
        tree = {
            "type": "team_players_match",
            "params": {
                "mode": "any",
                "condition": {
                    "OR": [
                        {"type": "player_div", "params": {"op": ">=", "value": 20}},
                        {"type": "player_role", "params": {"role": "Support"}},
                    ]
                },
            },
        }
        result = await evaluator.evaluate(self.db.shim, tree, await self.context(REAL_TOURNAMENT_ID, grid=CLIMB_GRID))
        self.assertIsInstance(result, set)

    async def test_or_player_div_keeps_both_branches(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Roster", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        high = self.db.team(REAL_TOURNAMENT_ID, "high", captain_id=REAL_HOME_USER)
        support = self.db.team(REAL_TOURNAMENT_ID, "support", captain_id=REAL_AWAY_USER)
        neither = self.db.team(REAL_TOURNAMENT_ID, "neither", captain_id=USER_C)
        self.db.player(REAL_TOURNAMENT_ID, high, self.db.member(REAL_HOME_USER), name="high", role="damage", rank=2500)
        self.db.player(
            REAL_TOURNAMENT_ID,
            support,
            self.db.member(REAL_AWAY_USER),
            name="sup",
            role="support",
            rank=500,
        )
        self.db.player(REAL_TOURNAMENT_ID, neither, self.db.member(USER_C), name="low", role="damage", rank=500)
        self.db.session.commit()
        tree = {
            "type": "team_players_match",
            "params": {
                "mode": "any",
                "condition": {
                    "OR": [
                        {"type": "player_div", "params": {"op": ">=", "value": 20}},
                        {"type": "player_role", "params": {"role": "Support"}},
                    ]
                },
            },
        }
        result = await evaluator.evaluate(self.db.shim, tree, await self.context(REAL_TOURNAMENT_ID, grid=CLIMB_GRID))
        self.assertEqual(
            {(REAL_HOME_USER, REAL_TOURNAMENT_ID), (REAL_AWAY_USER, REAL_TOURNAMENT_ID)},
            result,
        )

    async def test_count_zero_finds_team_with_no_supports(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Roster", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        with_support = self.db.team(REAL_TOURNAMENT_ID, "mixed", captain_id=REAL_HOME_USER)
        no_support = self.db.team(REAL_TOURNAMENT_ID, "damage", captain_id=REAL_AWAY_USER)
        self.db.player(
            REAL_TOURNAMENT_ID,
            with_support,
            self.db.member(REAL_HOME_USER),
            name="sup",
            role="support",
        )
        self.db.player(REAL_TOURNAMENT_ID, with_support, self.db.member(USER_C), name="damage", role="damage")
        self.db.player(REAL_TOURNAMENT_ID, no_support, self.db.member(REAL_AWAY_USER), name="damage2", role="damage")
        self.db.player(REAL_TOURNAMENT_ID, no_support, self.db.member(USER_D), name="damage3", role="damage")
        self.db.session.commit()
        tree = {
            "type": "team_players_match",
            "params": {
                "mode": "count",
                "count_op": "==",
                "count_value": 0,
                "condition": {"type": "player_role", "params": {"role": "Support"}},
            },
        }
        result = await evaluator.evaluate(self.db.shim, tree, await self.context(REAL_TOURNAMENT_ID))
        self.assertEqual(
            {(REAL_AWAY_USER, REAL_TOURNAMENT_ID), (USER_D, REAL_TOURNAMENT_ID)},
            result,
        )


class TournamentFormatNodeTests(_NodeCase):
    async def test_swiss_only_tournament_is_not_round_robin(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Swiss", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        self.db.stage(REAL_TOURNAMENT_ID, name="swiss", stage_type=StageType.SWISS, order=1)
        team = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        self.db.player(REAL_TOURNAMENT_ID, team, self.db.member(REAL_HOME_USER), name="home")
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "tournament_format", "params": {"format": "round_robin"}},
            await self.context(REAL_TOURNAMENT_ID),
        )
        self.assertEqual(set(), result)

    async def test_round_robin_stage_matches(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="RR", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        self.db.stage(REAL_TOURNAMENT_ID, name="groups", stage_type=StageType.ROUND_ROBIN, order=1)
        team = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        self.db.player(REAL_TOURNAMENT_ID, team, self.db.member(REAL_HOME_USER), name="home")
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "tournament_format", "params": {"format": "round_robin"}},
            await self.context(REAL_TOURNAMENT_ID),
        )
        self.assertEqual({(REAL_HOME_USER, REAL_TOURNAMENT_ID)}, result)


class StableStreakTests(_NodeCase):
    async def test_min_streak_one_awards_a_single_participation(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Once", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        team = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        self.db.player(REAL_TOURNAMENT_ID, team, self.db.member(REAL_HOME_USER), name="home", role="damage")
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "stable_streak", "params": {"fields": ["role"], "min_streak": 1}},
            await self.context(None, grid=CLIMB_GRID),
        )
        self.assertEqual({(REAL_HOME_USER,)}, result)

    async def test_unknown_role_is_not_a_stable_value(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Once", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        team = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        self.db.player(REAL_TOURNAMENT_ID, team, self.db.member(REAL_HOME_USER), name="home", role=None)
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "stable_streak", "params": {"fields": ["role"], "min_streak": 1}},
            await self.context(None, grid=CLIMB_GRID),
        )
        self.assertEqual(set(), result)


class DivSpanTests(_NodeCase):
    async def test_climb_is_last_minus_first_not_unsigned_range(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="T1", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        self.db.tournament(LATER_TOURNAMENT_ID, name="T2", is_hidden=False, start=datetime(2026, 2, 1, tzinfo=UTC))
        climber_t1 = self.db.team(REAL_TOURNAMENT_ID, "c1", captain_id=REAL_HOME_USER)
        dropper_t1 = self.db.team(REAL_TOURNAMENT_ID, "d1", captain_id=REAL_AWAY_USER)
        climber_t2 = self.db.team(LATER_TOURNAMENT_ID, "c2", captain_id=REAL_HOME_USER)
        dropper_t2 = self.db.team(LATER_TOURNAMENT_ID, "d2", captain_id=REAL_AWAY_USER)
        self.db.player(REAL_TOURNAMENT_ID, climber_t1, self.db.member(REAL_HOME_USER), name="up", rank=500)
        self.db.player(LATER_TOURNAMENT_ID, climber_t2, self.db.member(REAL_HOME_USER), name="up", rank=2500)
        self.db.player(REAL_TOURNAMENT_ID, dropper_t1, self.db.member(REAL_AWAY_USER), name="down", rank=2500)
        self.db.player(LATER_TOURNAMENT_ID, dropper_t2, self.db.member(REAL_AWAY_USER), name="down", rank=500)
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "div_span", "params": {"op": ">=", "value": 10}},
            await self.context(None, grid=CLIMB_GRID),
        )
        self.assertEqual({(REAL_HOME_USER,)}, result)


class WinrateCompletedTests(_NodeCase):
    async def test_open_encounter_scores_do_not_affect_tournament_winrate(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="WR", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        home = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        away = self.db.team(REAL_TOURNAMENT_ID, "away", captain_id=REAL_AWAY_USER)
        self.db.player(REAL_TOURNAMENT_ID, home, self.db.member(REAL_HOME_USER), name="home")
        self.db.player(REAL_TOURNAMENT_ID, away, self.db.member(REAL_AWAY_USER), name="away")
        self.db.encounter(
            REAL_TOURNAMENT_ID, home, away, first_score=2, second_score=0, status=EncounterStatus.COMPLETED
        )
        self.db.encounter(REAL_TOURNAMENT_ID, home, away, first_score=0, second_score=5, status=EncounterStatus.OPEN)
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "tournament_winrate", "params": {"op": ">=", "value": 0.99}},
            await self.context(REAL_TOURNAMENT_ID),
        )
        self.assertEqual({(REAL_HOME_USER, REAL_TOURNAMENT_ID)}, result)

    async def test_open_encounter_scores_do_not_affect_global_winrate(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="WR", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        home = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        away = self.db.team(REAL_TOURNAMENT_ID, "away", captain_id=REAL_AWAY_USER)
        self.db.player(REAL_TOURNAMENT_ID, home, self.db.member(REAL_HOME_USER), name="home")
        self.db.player(REAL_TOURNAMENT_ID, away, self.db.member(REAL_AWAY_USER), name="away")
        self.db.encounter(
            REAL_TOURNAMENT_ID, home, away, first_score=2, second_score=0, status=EncounterStatus.COMPLETED
        )
        self.db.encounter(REAL_TOURNAMENT_ID, home, away, first_score=0, second_score=5, status=EncounterStatus.OPEN)
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {"type": "global_winrate", "params": {"op": ">=", "value": 0.99}},
            await self.context(None),
        )
        self.assertEqual({(REAL_HOME_USER,)}, result)


class ClosenessMatchProjectionTests(_NodeCase):
    async def test_closeness_and_map_time_can_hit_non_min_match(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="Close", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        home = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        away = self.db.team(REAL_TOURNAMENT_ID, "away", captain_id=REAL_AWAY_USER)
        self.db.player(REAL_TOURNAMENT_ID, home, self.db.member(REAL_HOME_USER), name="home")
        self.db.player(REAL_TOURNAMENT_ID, away, self.db.member(REAL_AWAY_USER), name="away")
        encounter = self.db.encounter(REAL_TOURNAMENT_ID, home, away, closeness=0.9)
        first = self.db.match(encounter, home, away, time=100)
        second = self.db.match(encounter, home, away, time=999)
        self.assertLess(first, second)
        self.db.session.commit()
        result = await evaluator.evaluate(
            self.db.shim,
            {
                "AND": [
                    {"type": "match_criteria", "params": {"field": "closeness", "op": ">=", "value": 0.5}},
                    {"type": "match_criteria", "params": {"field": "match_time", "op": "==", "value": 999}},
                ]
            },
            await self.context(REAL_TOURNAMENT_ID),
        )
        self.assertEqual(
            {(REAL_HOME_USER, REAL_TOURNAMENT_ID, second), (REAL_AWAY_USER, REAL_TOURNAMENT_ID, second)},
            result,
        )


class HeroKdBestTests(_NodeCase):
    def _hero(self, slug: str) -> int:
        hero_id = self.db._id()
        self.db.insert(
            models.CatalogEntity.__table__,
            id=hero_id,
            discipline="overwatch",
            kind="character",
            slug=slug,
            name=slug.title(),
            image_path=f"{slug}.png",
            attrs={"class": "support"},
            aliases=[],
        )
        return hero_id

    async def test_per_hero_rules_share_one_query_and_keep_their_own_winner(self) -> None:
        self.db.tournament(REAL_TOURNAMENT_ID, name="KD", is_hidden=False, start=datetime(2026, 1, 1, tzinfo=UTC))
        home = self.db.team(REAL_TOURNAMENT_ID, "home", captain_id=REAL_HOME_USER)
        away = self.db.team(REAL_TOURNAMENT_ID, "away", captain_id=REAL_AWAY_USER)
        self.db.player(REAL_TOURNAMENT_ID, home, self.db.member(REAL_HOME_USER), name="home")
        self.db.player(REAL_TOURNAMENT_ID, away, self.db.member(REAL_AWAY_USER), name="away")
        match_id = self.db.match(self.db.encounter(REAL_TOURNAMENT_ID, home, away), home, away)
        tracer, ana, kiriko, genji = (self._hero(slug) for slug in ("tracer", "ana", "kiriko", "genji"))
        # Home tops tracer (5.0 vs 2.0); away tops ana (6.0 vs 1.0). Both have 3.0 on the other two: away has more
        # eliminations on kiriko, and needed less time for the same on genji.
        for user, team, hero, kills, deaths, seconds in (
            (REAL_HOME_USER, home, tracer, 10, 2, 300),
            (REAL_AWAY_USER, away, tracer, 4, 2, 300),
            (REAL_AWAY_USER, away, ana, 6, 1, 300),
            (REAL_HOME_USER, home, ana, 3, 3, 300),
            (REAL_HOME_USER, home, kiriko, 3, 1, 300),
            (REAL_AWAY_USER, away, kiriko, 6, 2, 400),
            (REAL_HOME_USER, home, genji, 3, 1, 300),
            (REAL_AWAY_USER, away, genji, 3, 1, 200),
        ):
            self.db.statistics(match_id, user, team, LogStatsName.Eliminations, kills, hero_id=hero)
            self.db.statistics(match_id, user, team, LogStatsName.Deaths, deaths, hero_id=hero)
            self.db.statistics(match_id, user, team, LogStatsName.HeroTimePlayed, seconds, hero_id=hero)
        self.db.session.commit()

        context = await self.context(REAL_TOURNAMENT_ID)
        executed = 0
        execute = self.db.shim.execute

        async def counting_execute(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
            nonlocal executed
            executed += 1
            return await execute(*args, **kwargs)

        self.db.shim.execute = counting_execute
        params = {"min_time": 60, "min_matches": 1}

        async def best(**extra: str) -> set:
            return await evaluator.evaluate(
                self.db.shim, {"type": "hero_kd_best", "params": {**params, **extra}}, context
            )

        self.assertEqual({(REAL_HOME_USER, REAL_TOURNAMENT_ID)}, await best(hero_slug="tracer"))
        for hero in ("ana", "kiriko", "genji"):
            self.assertEqual({(REAL_AWAY_USER, REAL_TOURNAMENT_ID)}, await best(hero_slug=hero), hero)
        self.assertEqual(set(), await best(hero_slug="mercy"))
        self.assertEqual({(REAL_HOME_USER, REAL_TOURNAMENT_ID), (REAL_AWAY_USER, REAL_TOURNAMENT_ID)}, await best())
        self.assertEqual(1, executed)


class DivisionNormalizerFlagTests(TestCase):
    def test_div_span_requires_normalized_divisions(self) -> None:
        def needs(tree: dict) -> bool:
            return requires_normalized_divisions(tree, discipline="overwatch")

        self.assertTrue(needs({"type": "div_span", "params": {"op": ">=", "value": 10}}))
        self.assertFalse(needs({"type": "match_win"}))
        # Through AND/NOT and a player sub-condition; stable_streak only when it tracks division.
        self.assertTrue(
            needs(
                {
                    "AND": [
                        {"type": "match_win"},
                        {"NOT": {"type": "div_change", "params": {"direction": "up", "min_shift": 1}}},
                    ]
                }
            )
        )
        self.assertTrue(
            needs(
                {
                    "type": "team_players_match",
                    "params": {"mode": "any", "condition": {"type": "player_div", "params": {"op": ">=", "value": 3}}},
                }
            )
        )
        self.assertFalse(
            needs(
                {
                    "type": "team_players_match",
                    "params": {"mode": "any", "condition": {"type": "player_role", "params": {"role": "tank"}}},
                }
            )
        )
        self.assertTrue(needs({"type": "stable_streak", "params": {"fields": ["division"], "min_streak": 2}}))
        self.assertFalse(needs({"type": "stable_streak", "params": {"fields": ["role"], "min_streak": 2}}))
