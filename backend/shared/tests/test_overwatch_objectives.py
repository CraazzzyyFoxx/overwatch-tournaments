"""The objective events of a Workshop log without kills. Row values are of real logs, one per rule."""

from __future__ import annotations

import dataclasses

import pytest

from shared.disciplines.overwatch import ingest
from shared.tests.test_overwatch_decoder import CTX, row

MODES = {
    "Hybrid": "hybrid",
    "Escort": "escort",
    "Control": "control",
    "Точка возгорания": "flashpoint",
    "Clash": "clash",
    "Push": "push",
}
CONTEXT = dataclasses.replace(CTX, maps={(mode, "Map"): "map" for mode in MODES}, mode_codes=MODES)


def decode(mode: str, *rows: str, before: tuple[str, ...] = (), end: tuple[int, int] = (0, 3)):
    lines = [
        *before,
        row("match_start", 0, "Map", mode, "Team 1", "Team 2"),
        row("player_joined", 0, "A", "Team 1"),
        row("player_joined", 0, "B", "Team 2"),
        row("round_start", 0, 1, "Team 2", 0, 0, 0),
        *rows,
        row("match_end", 600, 1, *end),
    ]
    return ingest.decode("\n".join(lines).encode(), CONTEXT)


def told(doc) -> list[tuple]:
    return [(e.t, e.type, e.actor_team, dict(e.data)) for e in doc.events]


def test_a_payload_round_reads_point_checkpoint_and_the_end_of_the_route() -> None:
    doc = decode(
        "Hybrid",
        row("objective_captured", 76.56, 1, "Team 2", 1, 0, 0, 313.43),
        row("payload_progress", 95.4, 1, "Team 2", 1, "10.00"),
        row("objective_captured", 236.52, 1, "Team 2", 2, 0, 0, 243.51),
        row("payload_progress", 392.07, 1, "Team 2", 3, 0),
        row("round_end", 392.09, 1, "Team 2", 0, 3, 3, 0, 0, 88.04),
        row("objective_captured", 392.09, 1, "Team 2", 3, 0, 0, 88.04),
    )
    assert told(doc) == [
        (76.56, "objective_captured", "away", {"objective": "point"}),
        (95.4, "payload_progress", "away", {"progress": 10}),
        (236.52, "objective_captured", "away", {"objective": "checkpoint", "number": 1}),
        (392.09, "objective_captured", "away", {"objective": "destination"}),
        (392.09, "round_end", "home", {"score": 0, "opponent_score": 3}),
    ]
    assert doc.events[-1].target_team == "away"


def test_control_tells_the_hold_from_the_capturing_teams_side() -> None:
    doc = decode(
        "Control",
        row("objective_captured", 164.57, 1, "Team 2", 2, 92.76, 0.01, 0),
        row("round_end", 195.4, 1, 0, 1, 0, 2, 100, 18.45, 0),
    )
    assert told(doc) == [
        (164.57, "objective_captured", "away", {"objective": "point", "progress": 0, "opponent_progress": 93}),
        (
            195.4,
            "round_end",
            "home",
            {"score": 1, "opponent_score": 0, "progress": 100, "opponent_progress": 18},
        ),
    ]


def test_flashpoint_names_nobody_because_its_log_always_says_the_second_team() -> None:
    doc = decode(
        "Точка возгорания",
        row("objective_updated", 107.16, 2, 0, 2),
        row("objective_captured", 107.16, 2, "Team 2", 2, 0, 0, 40),
        row("objective_updated", 284.07, 3, 2, 4),
        # Later logs leave the update out, and some switches altogether.
        row("objective_captured", 512.4, 5, "Team 2", 3, 0, 0, 40),
    )
    assert told(doc) == [
        (107.16, "objective_captured", None, {"objective": "point", "number": 1}),
        (284.07, "objective_captured", None, {"objective": "point", "number": 2}),
        (512.4, "objective_captured", None, {"objective": "point", "number": 4}),
    ]


def test_clash_reads_the_team_from_the_direction_and_the_score_from_the_progress() -> None:
    doc = decode(
        "Clash",
        row("objective_updated", 83, 1, 2, 1),
        row("objective_updated", 124.73, 1, 1, 2),
        row("objective_captured", 124.73, 1, "Team 2", 2, 0, 0, 0),
        row("round_end", 415.58, 1, "Team 2", 0, 0, 4, 5, 4, 0),
        before=(row("objective_updated", 0, 1, 0, 2),),
        end=(0, 0),
    )
    assert told(doc) == [
        (83.0, "objective_captured", "away", {"objective": "point"}),
        (124.73, "objective_captured", "home", {"objective": "point"}),
        (415.58, "round_end", "home", {"score": 5, "opponent_score": 4}),
    ]


@pytest.mark.parametrize(
    ("mode", "rows"),
    [
        ("Push", (row("round_end", 377.35, 1, "Team 2", 0, 0, 0, 0, 0, 222.78),)),
        (
            "Escort",
            (
                row("kill", 10, "Team 1", "A", "Ana", "Team 2", "B", "Reaper", 0, 100, "False", "False"),
                row("objective_captured", 153.43, 1, "Team 2", 1, 0, 0, 236.57),
            ),
        ),
    ],
    ids=["push says nothing", "a log with kills keeps its own timeline"],
)
def test_no_objective_events(mode: str, rows: tuple[str, ...]) -> None:
    assert [e.type for e in decode(mode, *rows).events if e.type != "kill"] == []


def test_a_broken_objective_row_does_not_cost_the_log() -> None:
    doc = decode(
        "Escort",
        row("objective_captured", 100, 1),
        row("payload_progress", 110, 1, "Team 2", 1, "soon"),
        row("payload_progress", 120, 1, "Team 2", 1, "1e309"),
        row("payload_progress", -5, 1, "Team 2", 1, 10),
        row("payload_progress", "inf", 1, "Team 2", 1, 10),
        row("objective_captured", 153.43, 1, "Team 2", 1, 0, 0, 236.57),
    )
    assert told(doc) == [(153.43, "objective_captured", "away", {"objective": "checkpoint", "number": 1})]


def test_the_backfill_reads_what_the_decoder_would() -> None:
    raw = "\n".join(
        [
            row("match_start", 0, "Map", "Escort", "Team 1", "Team 2"),
            row("round_start", 0, 1, "Team 2", 0, 0, 0),
            row("objective_captured", 153.43, 1, "Team 2", 1, 0, 0, 236.57),
            row("match_end", 600, 1, 0, 1),
        ]
    ).encode()
    events = ingest.decode_objectives(raw, "escort", "log")
    assert [(e["type"], e["t"], e["segment"]) for e in events] == [("objective_captured", 153.43, 1)]
