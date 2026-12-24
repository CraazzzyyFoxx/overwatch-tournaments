"""What one press in the caster's panel changes, and what of it is public. Pure rules, no database."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest import TestCase

from shared.models.stream.cast import CastState
from src.domain.cast import changed_columns, public_picks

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

    def test_every_scene_press_is_a_new_command(self) -> None:
        state = _state(scene="match")
        self.assertEqual(self.change(state, scene="match"), {"scene": "match", "scene_at": NOW, "scene_command": 5})
        self.assertNotIn("scene_command", self.change(state, scene=None))

    def test_a_break_counts_from_now_and_zero_ends_it(self) -> None:
        self.assertEqual(self.change(pause_minutes=5), {"pause_until": NOW + timedelta(minutes=5)})
        self.assertEqual(self.change(pause_minutes=0), {"pause_until": None})

    def test_marks_are_added_taken_back_and_never_mutated_in_place(self) -> None:
        state = _state()
        self.assertEqual(self.change(state, mark={"position": 2, "team_id": 701}), {"marks": {"1": 700, "2": 701}})
        self.assertEqual(self.change(state, mark={"position": 1, "team_id": None}), {"marks": {}})
        self.assertEqual(self.change(state, mark=None), {"marks": {}})
        # JSONB does not track mutation: the stored dict must stay as it was.
        self.assertEqual(state.marks, {"1": 700})


class PublicPicksTests(TestCase):
    def test_a_hidden_tournament_reads_as_none_chosen(self) -> None:
        self.assertEqual(
            public_picks(_state(), tournament_public=False),
            {"tournament_id": None, "encounter_id": None, "next_encounter_id": None, "swapped": False, "marks": []},
        )

    def test_marks_come_in_map_order_and_leave_with_their_match(self) -> None:
        state = _state(marks={"10": 1, "2": 2})
        self.assertEqual([m["position"] for m in public_picks(state, tournament_public=True)["marks"]], [2, 10])
        self.assertEqual(public_picks(_state(encounter_id=None), tournament_public=True)["marks"], [])
