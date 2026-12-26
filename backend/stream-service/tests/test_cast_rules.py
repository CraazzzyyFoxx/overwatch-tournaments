"""What one press in the caster's panel changes, and what of it is public. Pure rules, no database."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest import TestCase

from shared.models.stream.cast import CastState
from shared.repository.cast import CastAccountRow, CastGameRow
from src.domain.cast import CASTER_WAIT, changed_columns, public_picks
from src.domain.cast_live import RosterPlayer, killer, log_position, reported_team

NOW = datetime(2026, 12, 24, 18, 0, tzinfo=UTC)


def _state(**columns: Any) -> CastState:
    return CastState(
        **{
            "workspace_id": 1,
            "tournament_id": 7,
            "encounter_id": 70,
            "next_encounter_id": 71,
            "scene_command": 4,
            "swapped": True,
            "marks": {"1": 700},
            "pause_until": NOW,
            **columns,
        }
    )


class ChangedColumnsTests(TestCase):
    def change(self, state: CastState | None = None, **change: Any) -> dict[str, Any]:
        return changed_columns(state or _state(), change, now=NOW)

    def test_another_tournament_clears_everything_about_the_old_one(self) -> None:
        self.assertEqual(
            self.change(tournament_id=8),
            {
                "tournament_id": 8,
                "encounter_id": None,
                "next_encounter_id": None,
                "marks": {},
                "swapped": False,
                "pause_until": None,
                "wait_until": None,
                "lobby": None,
                "next_lobby": None,
                "banner": None,
                "live_logs": {},
            },
        )

    def test_the_same_tournament_again_changes_nothing(self) -> None:
        self.assertEqual(self.change(tournament_id=7), {})

    def test_the_next_match_on_air_leaves_next_empty_and_starts_clean(self) -> None:
        columns = self.change(encounter_id=71)
        self.assertEqual((columns["encounter_id"], columns["next_encounter_id"]), (71, None))
        self.assertEqual((columns["marks"], columns["swapped"]), ({}, False))

    def test_a_break_on_screen_outlives_the_change_of_matches(self) -> None:
        for encounter_id in (71, None):
            self.assertNotIn("pause_until", self.change(encounter_id=encounter_id))

    def test_another_match_on_air_keeps_the_next_one(self) -> None:
        self.assertNotIn("next_encounter_id", self.change(encounter_id=72))
        self.assertNotIn("next_encounter_id", self.change(encounter_id=None))

    def test_one_request_applies_tournament_then_matches_then_the_rest(self) -> None:
        columns = self.change(
            mark={"position": 2, "team_id": 801},
            swapped=True,
            encounter_id=80,
            next_encounter_id=81,
            tournament_id=8,
        )
        self.assertEqual((columns["tournament_id"], columns["encounter_id"], columns["next_encounter_id"]), (8, 80, 81))
        self.assertEqual((columns["marks"], columns["swapped"]), ({"2": 801}, True))

    def test_the_teams_wait_from_the_moment_the_caster_is_free_to_come(self) -> None:
        until = NOW + CASTER_WAIT
        idle = _state(encounter_id=None, next_encounter_id=None)
        for state, change, wait_until in (
            (idle, {"next_encounter_id": 71}, until),
            (idle, {"encounter_id": 70}, until),
            # He finishes the match on air: the next one's teams are his now.
            (_state(), {"encounter_id": None}, until),
            (_state(next_encounter_id=None), {"encounter_id": None}, None),
            (_state(encounter_id=None), {"next_encounter_id": None}, None),
        ):
            with self.subTest(change=change, on_air=state.encounter_id, upcoming=state.next_encounter_id):
                self.assertEqual(self.change(state, **change)["wait_until"], wait_until)
        # Busy with the match on air, he keeps nobody's clock running but its own.
        self.assertNotIn("wait_until", self.change(next_encounter_id=72))
        # The same press twice gives him no more time.
        self.assertNotIn("wait_until", self.change(encounter_id=70))
        self.assertNotIn("wait_until", self.change(_state(encounter_id=None), next_encounter_id=71))

    def test_an_answer_to_one_match_leaves_the_other_alone(self) -> None:
        for answer in ("released", None):
            self.assertEqual(self.change(lobby={"encounter_id": 70, "state": answer}), {"lobby": answer})
            self.assertEqual(self.change(lobby={"encounter_id": 71, "state": answer}), {"next_lobby": answer})

    def test_an_answer_goes_on_air_with_its_match_and_is_forgotten_with_it(self) -> None:
        answered = _state(lobby="joined", next_lobby="released")
        for change, answers in (
            ({"encounter_id": 71}, ("released", None)),
            ({"encounter_id": 72}, (None, "released")),
            ({"encounter_id": None}, (None, "released")),
            # Picked again another day, the match waits anew.
            ({"next_encounter_id": None}, ("joined", None)),
            ({"next_encounter_id": 72}, ("joined", None)),
            ({"tournament_id": 8}, (None, None)),
        ):
            with self.subTest(change=change):
                columns = self.change(answered, **change)
                self.assertEqual((columns["lobby"], columns["next_lobby"]), answers)

    def test_every_scene_press_is_a_new_command(self) -> None:
        state = _state(scene="match")
        self.assertEqual(self.change(state, scene="match"), {"scene": "match", "scene_at": NOW, "scene_command": 5})

    def test_the_scene_is_taken_off_without_a_new_command(self) -> None:
        self.assertEqual(self.change(_state(scene="match"), scene=None), {"scene": None, "scene_at": None})

    def test_a_break_counts_from_now_and_zero_ends_it(self) -> None:
        self.assertEqual(self.change(pause_minutes=5), {"pause_until": NOW + timedelta(minutes=5)})
        self.assertEqual(self.change(pause_minutes=0), {"pause_until": None})

    def test_a_clock_set_along_with_another_tournament_stays(self) -> None:
        start = NOW + timedelta(hours=2)
        self.assertEqual(self.change(tournament_id=8, pause_until=start)["pause_until"], start)

    def test_marks_are_added_taken_back_and_never_mutated_in_place(self) -> None:
        state = _state()
        self.assertEqual(self.change(state, mark={"position": 2, "team_id": 701}), {"marks": {"1": 700, "2": 701}})
        self.assertEqual(self.change(state, mark={"position": 1, "team_id": None}), {"marks": {}})
        self.assertEqual(self.change(state, mark=None), {"marks": {}})
        # JSONB does not track mutation: the stored dict must stay as it was.
        self.assertEqual(state.marks, {"1": 700})

    def test_only_another_match_forgets_which_map_a_log_is(self) -> None:
        self.assertNotIn("live_logs", self.change(encounter_id=70))
        self.assertEqual(self.change(encounter_id=71)["live_logs"], {})


class PublicPicksTests(TestCase):
    def test_a_hidden_tournament_reads_as_none_chosen(self) -> None:
        self.assertEqual(
            public_picks(_state(banner={"until": "2100-01-01T00:00:00+00:00"}), tournament_public=False, now=NOW),
            {
                "tournament_id": None,
                "encounter_id": None,
                "next_encounter_id": None,
                "swapped": False,
                "marks": [],
                "lobby": None,
                "next_lobby": None,
                "wait_until": None,
                "banner": None,
            },
        )

    def test_the_public_never_reads_whom_to_invite(self) -> None:
        state = _state(lobby="released", next_lobby="joined", wait_until=NOW, invite_tag="Caster#1")
        public = public_picks(state, tournament_public=True, now=NOW)
        self.assertEqual((public["lobby"], public["next_lobby"], public["wait_until"]), ("released", "joined", NOW))
        self.assertNotIn("Caster#1", str(public))

    def test_marks_come_in_map_order_and_leave_with_their_match(self) -> None:
        state = _state(marks={"10": 1, "2": 2})
        self.assertEqual(
            [m["position"] for m in public_picks(state, tournament_public=True, now=NOW)["marks"]], [2, 10]
        )
        self.assertEqual(public_picks(_state(encounter_id=None), tournament_public=True, now=NOW)["marks"], [])


def _player(team_id: int, name: str, *tags: str) -> RosterPlayer:
    return RosterPlayer(team_id, 1, name, name, [CastAccountRow(tag, False, False) for tag in tags], False)


class LiveLogTests(TestCase):
    ROSTER = [
        _player(700, "Anna", "SoulMage#2130"),
        _player(700, "Bob#11"),
        _player(701, "Bob"),
        _player(701, "Carl", "Имя#5"),
    ]

    def test_a_report_is_about_the_two_teams_of_the_match(self) -> None:
        anna, bob, carl = "soulmage", "Bob", "ИМЯ"
        for names, opponents, team_id in (
            ([anna, bob], [bob, carl], 700),
            ([bob, carl], [anna, bob], 701),
            ([anna], [carl], 700),  # a duel
            ([anna, "x", "y"], [bob, carl], None),  # one familiar name among strangers
            ([anna, bob], ["x", carl], None),
            ([anna, bob], ["x", "y"], None),
            ([anna], ["Bob#11", "Anna"], None),  # a team that warms up against itself
            ([bob], [carl], None),
            ([anna, carl], [bob, carl], None),
            (["#5"], [carl], None),
        ):
            with self.subTest(names=names, opponents=opponents):
                self.assertEqual(reported_team(names, opponents, self.ROSTER), team_id)

    def test_the_killer_is_one_player_of_the_team(self) -> None:
        self.assertEqual(killer("SOULMAGE", 700, self.ROSTER), self.ROSTER[0])
        self.assertIsNone(killer("SOULMAGE", 701, self.ROSTER))
        self.assertIsNone(killer("bob", 700, [*self.ROSTER, _player(700, "Bob the second", "Bob#2")]))

    def test_a_log_is_a_map_by_its_name_else_by_the_order(self) -> None:
        def position(*, maps: tuple[int, ...] = (), games: Any = (), marks: Any = None, logs: Any = None) -> int | None:
            return log_position("new", map_ids=maps, games=games, best_of=3, marks=marks or {}, live_logs=logs or {})

        series = [CastGameRow(1, 10, True), CastGameRow(2, 11, False), CastGameRow(3, 12, False)]
        self.assertEqual(position(maps=(12,), games=series), 3)
        self.assertEqual(position(maps=(12,), games=series, logs={"new": 2}), 2)
        # A map of the catalog that this series does not have, while the next one is known.
        self.assertIsNone(position(maps=(99,), games=series))
        self.assertEqual(position(maps=(99,), games=series[:1]), 2)
        # The same map twice in a series.
        twice = [CastGameRow(1, 10, True), CastGameRow(2, 11, False), CastGameRow(3, 10, False)]
        self.assertEqual(position(maps=(10,), games=twice), 3)
        # The caster marked the map before its log was heard of; a mark the log made itself is a map of its own.
        self.assertEqual(position(marks={"1": 700}), 1)
        self.assertEqual(position(marks={"1": 700}, logs={"old": 1}), 2)
        # The official result has replaced his mark: that map is over.
        self.assertEqual(position(games=series, marks={"1": 700}), 2)
        self.assertIsNone(position(marks={"1": 7, "2": 7, "3": 7}, logs={"a": 1, "b": 2, "c": 3}))
