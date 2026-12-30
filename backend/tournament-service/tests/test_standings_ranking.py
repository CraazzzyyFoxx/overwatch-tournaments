"""Ranking engine: what the tiebreak order really is, and who ends up tied.

Pure functions over constructed ``RankedStageTeam``s -- no session, no fixtures.
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))


from shared.domain import stage_ranking  # noqa: E402
from tests._stage_regulation import stage_regulation  # noqa: E402


def _team(team_id: int, **fields) -> stage_ranking.RankedStageTeam:
    team = stage_ranking.RankedStageTeam(team_id=team_id)
    for name, value in fields.items():
        setattr(team, name, value)
    return team


def _stage(tiebreak_order: list | None) -> SimpleNamespace:
    return SimpleNamespace(
        **stage_regulation(tiebreak_order=tiebreak_order),
        stage_type=stage_ranking.StageType.SWISS,
    )


class NormalizeTiebreakOrderTests(TestCase):
    def test_the_stored_sequence_is_honoured_verbatim(self) -> None:
        # Including a demoted `points`: a0f866e2 removed the hoist because the
        # order an organizer stored is their call, not the engine's.
        self.assertEqual(
            ["match_wins", "points"],
            stage_ranking.normalize_tiebreak_order(["match_wins", "points"]),
        )

    def test_the_retired_manual_override_step_is_dropped_as_unknown(self) -> None:
        # Fixed places are pins now, applied after ranking; a stored order that
        # still names the old step must not keep a metric that scores nothing.
        self.assertEqual(
            ["points", "buchholz"],
            stage_ranking.normalize_tiebreak_order(["points", "manual_override", "buchholz"]),
        )

    def test_unknown_metrics_are_dropped(self) -> None:
        # "elo" would score every team 0, which is indistinguishable from a
        # tiebreaker that fired and separated nobody.
        self.assertEqual(
            ["points", "buchholz"],
            stage_ranking.normalize_tiebreak_order(["points", "elo", "buchholz", 7, None]),
        )

    def test_duplicates_collapse_to_the_first_occurrence(self) -> None:
        self.assertEqual(
            ["buchholz", "head_to_head", "points"],
            stage_ranking.normalize_tiebreak_order(["buchholz", "head_to_head", "buchholz", "points"]),
        )

    def test_stage_with_garbage_order_falls_back_to_its_preset(self) -> None:
        # A list of nothing usable is not "an empty order", it is "unconfigured".
        self.assertEqual(stage_ranking._tiebreak_order(_stage([])), stage_ranking._tiebreak_order(_stage(None)))
        self.assertIn("median_buchholz", stage_ranking._tiebreak_order(_stage([1, 2])))
        self.assertIn("median_buchholz", stage_ranking._tiebreak_order(_stage(["manual_override"])))


class DeterministicOrderTests(TestCase):
    def test_fully_equal_teams_do_not_depend_on_input_order(self) -> None:
        first = stage_ranking._sort_ranked_teams(
            [_team(9, points=3.0), _team(2, points=3.0), _team(5, points=3.0)],
            tiebreak_order=["points"],
        )
        second = stage_ranking._sort_ranked_teams(
            [_team(5, points=3.0), _team(9, points=3.0), _team(2, points=3.0)],
            tiebreak_order=["points"],
        )
        self.assertEqual([2, 5, 9], [team.team_id for team in first])
        self.assertEqual([team.team_id for team in first], [team.team_id for team in second])


class TieGroupTests(TestCase):
    ORDER = ["points", "match_wins"]

    def _ranked(self, teams: list[stage_ranking.RankedStageTeam]):
        ordered = stage_ranking._sort_ranked_teams(teams, tiebreak_order=self.ORDER)
        stage_ranking.assign_tie_groups(ordered, tiebreak_order=self.ORDER)
        return ordered

    def test_equal_teams_share_their_head_position_and_others_stay_none(self) -> None:
        ordered = self._ranked(
            [
                _team(1, points=5.0, wins=5),
                _team(2, points=3.0, wins=3),
                _team(3, points=3.0, wins=3),
                _team(4, points=1.0, wins=1),
            ]
        )
        self.assertEqual([None, 2, 2, None], [team.tie_group for team in ordered])

    def test_a_metric_that_separates_them_ends_the_tie(self) -> None:
        ordered = self._ranked([_team(1, points=3.0, wins=2), _team(2, points=3.0, wins=1)])
        self.assertEqual([None, None], [team.tie_group for team in ordered])

    def test_dropping_that_metric_from_the_order_ties_them_again(self) -> None:
        # This is what "disable a tiebreaker" does: the metric is simply absent
        # from the stage's order, so teams it used to separate now tie.
        teams = [_team(1, points=3.0, wins=2), _team(2, points=3.0, wins=1)]
        ordered = stage_ranking._sort_ranked_teams(teams, tiebreak_order=["points"])
        stage_ranking.assign_tie_groups(ordered, tiebreak_order=["points"])
        self.assertEqual([1, 1], [team.tie_group for team in ordered])

    def test_two_separate_clusters_get_separate_heads(self) -> None:
        ordered = self._ranked(
            [
                _team(1, points=5.0, wins=1),
                _team(2, points=5.0, wins=1),
                _team(3, points=2.0, wins=0),
                _team(4, points=2.0, wins=0),
            ]
        )
        self.assertEqual([1, 1, 3, 3], [team.tie_group for team in ordered])


class FfaTiebreakTests(TestCase):
    """Plan §5.4: the lobby metrics, and what "no games yet" ranks as."""

    ORDER = ["points", "ffa_last_placement"]

    def test_ffa_metrics_are_known_and_garbage_is_still_dropped(self) -> None:
        self.assertEqual(["ffa_game_wins"], stage_ranking.normalize_tiebreak_order(["ffa_game_wins", "bogus"]))

    def test_every_built_in_ffa_metric_survives_normalization(self) -> None:
        metrics = ["ffa_game_wins", "ffa_best_placement", "ffa_last_placement"]
        self.assertEqual(metrics, stage_ranking.normalize_tiebreak_order(metrics))

    def test_a_column_metric_survives_only_while_its_column_exists(self) -> None:
        # The order is stored as text; deleting a column must not leave a
        # tiebreaker that scores every team 0 -- indistinguishable from one
        # that fired and separated nobody.
        order = ["points", "ffa_stat:kills"]
        self.assertEqual(order, stage_ranking.normalize_tiebreak_order(order, ffa_columns=["kills", "deaths"]))
        self.assertEqual(["points"], stage_ranking.normalize_tiebreak_order(order, ffa_columns=["deaths"]))
        self.assertEqual(["points"], stage_ranking.normalize_tiebreak_order(order))

    def test_the_retired_ffa_score_metric_is_dropped(self) -> None:
        self.assertEqual([], stage_ranking.normalize_tiebreak_order(["ffa_score"], ffa_columns=["score"]))

    def test_a_better_last_placement_breaks_a_points_tie(self) -> None:
        # Lower place is better, and the sort is descending -- the metric must
        # invert, or first place would rank below last.
        ordered = stage_ranking._sort_ranked_teams(
            [_team(1, points=6.0, ffa_last_placement=4), _team(2, points=6.0, ffa_last_placement=1)],
            tiebreak_order=self.ORDER,
        )
        self.assertEqual([2, 1], [team.team_id for team in ordered])

    def test_a_team_with_no_games_ranks_below_every_real_place(self) -> None:
        # `None` is "never played", not "placed 0th": a team the lobby has not
        # seen yet must not win the tiebreak against a team that did play.
        ordered = stage_ranking._sort_ranked_teams(
            [
                _team(1, points=0.0, ffa_last_placement=None),
                _team(2, points=0.0, ffa_last_placement=9),
                _team(3, points=0.0, ffa_last_placement=2),
            ],
            tiebreak_order=self.ORDER,
        )
        self.assertEqual([3, 2, 1], [team.team_id for team in ordered])

    def test_a_column_sum_and_game_wins_rank_higher_first(self) -> None:
        by_kills = stage_ranking._sort_ranked_teams(
            [_team(1, ffa_stats={"kills": 12.0}), _team(2, ffa_stats={"kills": 30.0})],
            tiebreak_order=["ffa_stat:kills"],
        )
        by_wins = stage_ranking._sort_ranked_teams(
            [_team(1, wins=0), _team(2, wins=3)],
            tiebreak_order=["ffa_game_wins"],
        )
        self.assertEqual([2, 1], [team.team_id for team in by_kills])
        self.assertEqual([2, 1], [team.team_id for team in by_wins])

    def test_a_team_with_no_value_for_the_column_ranks_last_on_it(self) -> None:
        ordered = stage_ranking._sort_ranked_teams(
            [_team(1, ffa_stats={}), _team(2, ffa_stats={"kills": 1.0})],
            tiebreak_order=["ffa_stat:kills"],
        )
        self.assertEqual([2, 1], [team.team_id for team in ordered])

    def test_an_ffa_league_stage_defaults_to_its_first_column(self) -> None:
        stage = SimpleNamespace(
            **stage_regulation(
                ffa_columns=[{"key": "kills", "label": "K"}, {"key": "deaths", "label": "D", "better": "lower"}],
                ffa_formula="kills * 2 - deaths",
            ),
            stage_type=stage_ranking.StageType.FFA_LEAGUE,
        )
        self.assertEqual("ffa_default", stage_ranking._rule_profile(stage))
        self.assertEqual(
            ["points", "ffa_game_wins", "ffa_stat:kills", "ffa_last_placement"],
            stage_ranking._tiebreak_order(stage),
        )


class ApplyPinsTests(TestCase):
    """A pin holds its place; everyone else keeps the computed order around it."""

    @staticmethod
    def _table(*team_ids: int) -> list[tuple[int, int]]:
        return [(team_id, place) for place, team_id in enumerate(team_ids, 1)]

    def test_no_pins_leave_the_table_as_ranked(self) -> None:
        ranked = [(1, 1), (2, 2), (3, 3), (4, 3), (5, 0)]
        self.assertEqual([(t, p, False) for t, p in ranked], stage_ranking.apply_pins(ranked, {}))

    def test_a_pinned_team_takes_its_place_and_the_rest_close_up_around_it(self) -> None:
        placed = stage_ranking.apply_pins(self._table(1, 2, 3, 4, 5, 6), {5: 2})
        self.assertEqual([1, 5, 2, 3, 4, 6], [team_id for team_id, _, _ in placed])
        self.assertEqual([1, 2, 3, 4, 5, 6], [position for _, position, _ in placed])
        self.assertEqual([5], [team_id for team_id, _, pinned in placed if pinned])

    def test_the_pin_holds_whatever_the_results_say_next(self) -> None:
        # Same pin, the engine now ranks the pinned team last: it stays second.
        placed = stage_ranking.apply_pins(self._table(2, 1, 6, 3, 4, 5), {5: 2})
        self.assertEqual([2, 5, 1, 6, 3, 4], [team_id for team_id, _, _ in placed])

    def test_pins_of_teams_outside_the_table_are_ignored(self) -> None:
        placed = stage_ranking.apply_pins(self._table(1, 2, 3), {99: 1})
        self.assertEqual([(1, 1, False), (2, 2, False), (3, 3, False)], placed)

    def test_a_table_that_shrank_under_its_pins_keeps_them_in_order_inside_it(self) -> None:
        # Pinned 4th and 5th, but only four teams are left: both stay in the
        # table, the later pin last, the earlier one right above it.
        placed = stage_ranking.apply_pins(self._table(1, 2, 3, 4), {3: 4, 4: 5})
        self.assertEqual([(1, 1, False), (2, 2, False), (3, 3, True), (4, 4, True)], placed)

    def test_unpinned_teams_that_shared_a_playoff_place_keep_sharing_it(self) -> None:
        # No third-place match: 3-3, and four teams share 5th.
        ranked = [(1, 1), (2, 2), (3, 3), (4, 3), (5, 5), (6, 5), (7, 5), (8, 5)]
        placed = stage_ranking.apply_pins(ranked, {4: 3})
        self.assertEqual(
            [(1, 1), (2, 2), (4, 3), (3, 4), (5, 5), (6, 5), (7, 5), (8, 5)],
            [(team_id, position) for team_id, position, _ in placed],
        )

    def test_a_pin_splits_a_shared_place_it_lands_in(self) -> None:
        ranked = [(1, 1), (2, 2), (3, 3), (4, 3), (5, 5), (6, 5), (7, 5), (8, 5)]
        placed = stage_ranking.apply_pins(ranked, {5: 5})
        self.assertEqual([5, 6, 6, 6], [position for _, position, _ in placed[4:]])

    def test_an_unplayed_team_stays_unranked_unless_pinned(self) -> None:
        ranked = [(1, 1), (2, 2), (3, 0), (4, 0)]
        placed = stage_ranking.apply_pins(ranked, {4: 3})
        self.assertEqual([(1, 1, False), (2, 2, False), (4, 3, True), (3, 0, False)], placed)

    def test_a_bracket_mid_way_keeps_the_places_above_its_first_ranked_one_for_the_teams_still_alive(self) -> None:
        # Semis played, final not: the semi losers share 3rd, the finalists have no place yet.
        ranked = [(1, 3), (2, 3), (3, 0), (4, 0)]
        self.assertEqual([(t, p, False) for t, p in ranked], stage_ranking.apply_pins(ranked, {}))
        self.assertEqual(
            [(2, 3, False), (1, 4, True), (3, 0, False), (4, 0, False)], stage_ranking.apply_pins(ranked, {1: 4})
        )
        # A finalist pinned last leaves one team alive above the semi losers.
        self.assertEqual(
            [(1, 2, False), (2, 2, False), (3, 4, True), (4, 0, False)], stage_ranking.apply_pins(ranked, {3: 4})
        )


class PinnedTieGroupTests(TestCase):
    ORDER = ["points"]

    def test_a_pinned_team_is_never_tied_and_splits_the_run_around_it(self) -> None:
        teams = [_team(1, points=3.0), _team(2, points=3.0), _team(3, points=3.0), _team(4, points=1.0)]
        ordered, pinned = stage_ranking._pin_group_table(
            stage_ranking._sort_ranked_teams(teams, tiebreak_order=self.ORDER), {3: 2}, tiebreak_order=self.ORDER
        )
        self.assertEqual([1, 3, 2, 4], [team.team_id for team in ordered])
        self.assertEqual({3}, pinned)
        self.assertEqual([None, None, None, None], [team.tie_group for team in ordered])

    def test_pinning_one_team_of_a_tie_leaves_the_others_tied(self) -> None:
        teams = [_team(1, points=3.0), _team(2, points=3.0), _team(3, points=3.0)]
        ordered, _ = stage_ranking._pin_group_table(
            stage_ranking._sort_ranked_teams(teams, tiebreak_order=self.ORDER), {1: 3}, tiebreak_order=self.ORDER
        )
        self.assertEqual([2, 3, 1], [team.team_id for team in ordered])
        self.assertEqual([1, 1, None], [team.tie_group for team in ordered])
