"""The odds simulator of analytics-service places a finished tournament exactly as the standings do.

It ranks from plain rows, without building ``Standing`` rows for every simulated finish; this holds the two equal.
"""

from __future__ import annotations

import importlib.util
import random
import sys
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from shared import models
from shared.core.enums import StageItemInputType, StageItemType, StageType
from shared.domain.bracket import generate_bracket
from shared.domain.stage_ranking import Seat, StageEncounter
from shared.domain.tournament_utils import sort_bracket_matches
from src.services.standings.service import (
    _build_elimination_stage_standings,
    _build_group_stage_standings,
    calculate_overall_positions,
)

_PATH = Path(__file__).resolve().parents[2] / "analytics-service" / "src" / "domain" / "odds.py"
_spec = importlib.util.spec_from_file_location("analytics_odds", _PATH)
assert _spec is not None and _spec.loader is not None
odds = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = odds  # its dataclasses look their module up
_spec.loader.exec_module(odds)


def _stage(stage_id: int, stage_type: StageType, *items: tuple[StageItemType, list[int]], **settings) -> models.Stage:
    return models.Stage(
        id=stage_id,
        order=stage_id,
        stage_type=stage_type,
        max_rounds=5,
        best_of_default=3,
        seed_ranking="slot",
        round_best_of=[],
        items=[
            models.StageItem(
                id=stage_id * 10 + order,
                order=order,
                type=kind,
                inputs=[
                    models.StageItemInput(slot=slot, team_id=team, input_type=StageItemInputType.FINAL)
                    for slot, team in enumerate(teams, 1)
                ],
            )
            for order, (kind, teams) in enumerate(items)
        ],
        **{"de_grand_final_type": "no_reset", "third_place_match": False} | settings,
    )


def _played(
    number: int, round_number: int, teams: tuple[int, int], score: tuple[int, int], item: int | None = None
) -> StageEncounter:
    home, away = score
    seats = Seat(teams[0], 1, home, 1 if home >= away else 2), Seat(teams[1], 2, away, 1 if away >= home else 2)
    return StageEncounter(number, round_number, None, item, True, seats)


def _play_groups(stage: models.Stage, rng: random.Random) -> list[StageEncounter]:
    out: list[StageEncounter] = []
    for item in stage.items:
        teams = [seat.team_id for seat in item.inputs]
        for p in generate_bracket(StageType.ROUND_ROBIN, teams).pairings:
            home = rng.randint(0, 2)
            out.append(_played(1000 + len(out), p.round_number, p.team_ids, (home, 2 - home), item.id))
    return out


def _play_bracket(stage: models.Stage, teams: list[int], rng: random.Random) -> list[StageEncounter]:
    skeleton = generate_bracket(stage.stage_type, teams, third_place_match=stage.third_place_match)
    seats = {p.local_id: list(p.team_ids) for p in skeleton.pairings}
    round_of = {p.local_id: p.round_number for p in skeleton.pairings}
    out: dict[int, StageEncounter] = {}
    while len(out) < len(seats):
        number = next(i for i, pair in seats.items() if i not in out and None not in pair)
        score = rng.choice([(2, 0), (2, 1), (1, 2), (0, 2)])
        played = _played(number, round_of[number], tuple(seats[number]), score)
        out[number] = replace(played, third_place=number in skeleton.third_place_ids)
        order = seats[number] if score[0] > score[1] else seats[number][::-1]
        for edge in skeleton.advancement_edges:
            if edge.source_local_id == number:
                seats[edge.target_local_id][edge.target_slot - 1] = order[edge.source_position - 1]
    final = max((e for e in out.values() if not e.third_place), key=lambda e: e.round)
    if stage.de_grand_final_type == "with_reset" and final.winner() == final.seats[1].team_id:
        pair = final.seats[0].team_id, final.seats[1].team_id
        out[len(out)] = _played(len(out), final.round + 1, pair, rng.choice([(2, 1), (0, 2)]))
    return list(out.values())


PLAYOFFS = {
    "no playoff": None,
    "single elimination with bronze": (StageType.SINGLE_ELIMINATION, 4, {"third_place_match": True}),
    "single elimination of six": (StageType.SINGLE_ELIMINATION, 6, {}),
    "double elimination": (StageType.DOUBLE_ELIMINATION, 6, {}),
    "double elimination with a reset": (StageType.DOUBLE_ELIMINATION, 8, {"de_grand_final_type": "with_reset"}),
}


@pytest.mark.parametrize("name", PLAYOFFS)
def test_a_finished_tournament_is_placed_as_its_standings_are(name: str) -> None:
    rng = random.Random(name)
    tournament = models.Tournament(id=1)
    group_type = StageItemType.GROUP
    for _ in range(20):
        teams = list(range(1, 13))
        rng.shuffle(teams)
        groups = _stage(1, StageType.ROUND_ROBIN, (group_type, teams[:7]), (group_type, teams[7:]))
        played = _play_groups(groups, rng)
        pins = {groups.items[0].id: {teams[0]: rng.randint(1, 7)}} if rng.random() < 0.5 else {}
        stages, rows = [odds.OddsStage(groups, encounters=played, pins=pins)], []
        for item in groups.items:
            mine = [e for e in played if e.stage_item_id == item.id]
            rows += _build_group_stage_standings(tournament, groups, item, mine, pins=pins.get(item.id, {}))
        models_of = [groups]
        if (playoff := PLAYOFFS[name]) is not None:
            stage_type, size, settings = playoff
            through = rng.sample(teams, size)
            bracket = _stage(2, stage_type, (StageItemType.SINGLE_BRACKET, through), **settings)
            encounters = _play_bracket(bracket, through, rng)
            stages.append(odds.OddsStage(bracket, encounters=encounters))
            rows += _build_elimination_stage_standings(tournament, bracket, sort_bracket_matches(encounters))
            models_of.append(bracket)
        expected: dict[int, int] = {}
        for row in calculate_overall_positions(rows, models_of):  # a later stage's place is the final one
            if row.overall_position > 0:
                expected[row.team_id] = row.overall_position

        plan = odds.OddsPlan([SimpleNamespace(id=team, avg_sr=0.0, total_sr=0) for team in teams], stages)
        places = odds.simulate(plan, np.zeros(12), np.eye(12), sims=3, seed=1)
        assert [dict(zip(teams, row, strict=True)) for row in places.tolist()] == [expected] * 3

        if playoff is not None:  # seeded and not played: other teams at the same places
            ahead = replace(plan, stages=[stages[0], odds.OddsStage(bracket)])
            for row in odds.simulate(ahead, np.zeros(12), np.eye(12), sims=3, seed=1).tolist():
                assert sorted(row) == sorted(expected.values())
