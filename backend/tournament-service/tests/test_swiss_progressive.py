"""The table rewards earlier points, but the next Monrad round does not."""

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock, MagicMock, patch

from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.enums import StageType
from shared.domain import stage_ranking
from shared.domain.bracket.swiss import generate_round
from shared.domain.flow.compute import ResultRow, compute_filter
from shared.domain.flow.config import FilterNodeConfig
from src.services.admin.stage import generation, stage_service
from src.services.standings import service

ORDER = ["points", "median_buchholz", "buchholz", "progressive_score", "match_wins"]


def _match(round_number, home, away, *, draw=False):
    return stage_ranking.StageEncounter(
        id=round_number * 100 + home,
        round=round_number,
        stage_id=7,
        stage_item_id=None,
        completed=True,
        seats=(stage_ranking.Seat(home, 1, 1, 1), stage_ranking.Seat(away, 2, int(draw), 1 if draw else 2)),
    )


def _stage(**settings):
    return models.Stage(id=7, stage_type=StageType.SWISS, tiebreak_order=ORDER, **settings)


def _rows(stage, matches, byes=()):
    return service._build_group_stage_standings(models.Tournament(id=10), stage, None, matches, byes=byes)


def test_progress_follows_round_numbers_not_entry_order_and_replays_corrections():
    games = [
        _match(3, 1, 2, draw=True),
        _match(3, 3, 4, draw=True),
        _match(1, 1, 4),
        _match(1, 2, 3, draw=True),
        _match(2, 3, 1),
        _match(2, 4, 2, draw=True),
    ]
    stage = _stage()
    first = {row.team_id: row for row in _rows(stage, games)}
    assert first[1].progressive_rounds == {"1": 1, "2": 1, "3": 1.5}
    assert first[2].progressive_rounds == {"1": 0.5, "2": 1, "3": 1.5}
    assert first[4].progressive_rounds == {"1": 0, "2": 0.5, "3": 1}
    games[2] = _match(1, 4, 1)
    corrected = {row.team_id: row for row in _rows(stage, games)}
    assert corrected[1].progressive_rounds == {"1": 0, "2": 0, "3": 0.5}
    assert corrected[4].progressive_rounds == {"1": 1, "2": 1.5, "3": 2}


def test_closed_rounds_only_including_custom_bye_values_and_a_legacy_bye():
    stage = _stage(win_points=3, draw_points=1, loss_points=-1, swiss_bye_points=1.5)
    games = [_match(1, 1, 2), _match(2, 2, 3, draw=True), _match(3, 3, 1), replace(_match(3, 4, 5), completed=False)]
    rows = {r.team_id: r for r in _rows(stage, games, [(3, 1), (1, 2), (2, 3), (4, None)])}
    assert rows[1].progressive_rounds == {"1": 3, "2": 4.5}
    assert rows[2].progressive_rounds == {"1": -1, "2": 0}
    assert rows[3].progressive_rounds == {"1": 1.5, "2": 2.5}
    assert rows[4].progressive_rounds == {"1": 1.5, "2": 1.5}
    assert _rows(stage, [replace(games[0], completed=False)], [(3, 1)])[0].progressive_rounds == {}


def test_opt_in_only_and_order_can_put_wins_first():
    stage = _stage()
    games = [_match(1, 1, 2), _match(1, 3, 4, draw=True), _match(2, 3, 1, draw=True), _match(2, 2, 4)]
    stage.tiebreak_order = ["points", "progressive_score", "match_wins"]
    assert [r.team_id for r in _rows(stage, games)] == [1, 3, 2, 4]
    stage.tiebreak_order = ["points", "match_wins", "progressive_score"]
    assert [r.team_id for r in _rows(stage, games)] == [1, 2, 3, 4]
    stage.tiebreak_order = None
    assert all(r.progressive_rounds is None for r in _rows(stage, games))
    stage.stage_type = StageType.ROUND_ROBIN
    stage.tiebreak_order = ORDER
    assert "progressive_score" not in stage_ranking._tiebreak_order(stage)
    assert all(r.progressive_rounds is None for r in _rows(stage, games))


def test_progress_breaks_qualification_tie_but_not_swiss_pairing_or_bye():
    # Each team has two wins, two losses and one bye. Even both Buchholz values tie.
    games = [
        _match(1, 2, 1),
        _match(1, 3, 4),
        _match(2, 5, 1),
        _match(2, 2, 3),
        _match(3, 4, 5),
        _match(3, 1, 3),
        _match(4, 3, 5),
        _match(4, 4, 2),
        _match(5, 5, 2),
        _match(5, 1, 4),
    ]
    byes = [(5, 1), (4, 2), (2, 3), (1, 4), (3, 5)]
    stage = _stage()
    rows = _rows(stage, games, byes)
    assert [
        (r.team_id, stage_ranking.progressive_score(r.progressive_rounds)) for r in rows if r.progressive_rounds
    ] == [
        (2, 12),
        (5, 10),
        (4, 9),
        (3, 8),
        (1, 6),
    ]
    assert all(r.tie_group is None for r in rows)
    ranked = [ResultRow(None, r.team_id, 10, r.position, r.points, r.tie_group) for r in rows]
    cut = compute_filter(FilterNodeConfig.model_validate({"mode": "per_item_top", "n": 4}), ranked, item_order={10: 0})
    assert [r.team_id for r in cut.ports["passed"]] == [2, 5, 4, 3]

    async def next_round():
        seats = [(game.id, seat.team_id) for game in games for seat in game.seats]
        session = MagicMock(spec=AsyncSession)
        session.execute.return_value = MagicMock()
        session.execute.return_value.all.return_value = seats
        with patch.object(generation, "bye_rounds_by_scope", AsyncMock(return_value={(7, None): byes})):
            records, played, number = await stage_service._get_swiss_generation_context(session, stage, None, games)
        assert records is not None and played is not None
        return generate_round(records, played, number, bye_history={1, 2, 3, 4, 5})

    enabled = asyncio.run(next_round())
    stage.tiebreak_order = [metric for metric in ORDER if metric != "progressive_score"]
    assert [r.tie_group for r in _rows(stage, games, byes)] == [1] * 5
    baseline = asyncio.run(next_round())
    assert enabled.bye_team_id == baseline.bye_team_id == 5
    assert [p.team_ids for p in enabled.pairings] == [p.team_ids for p in baseline.pairings]
