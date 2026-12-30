"""The rest of a tournament, played out: places, titles and what has no honest odds. No database."""

from __future__ import annotations

import itertools
import random
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from shared.core.enums import FlowNodeKind, StageItemInputType, StageItemType, StageType
from shared.domain.bracket import generate_bracket
from shared.domain.flow.validate import FlowEdgeSpec, FlowNodeSpec
from shared.domain.stage_ranking import Seat, StageEncounter
from src.domain import odds
from src.domain.odds import NoOdds, OddsLink, OddsPlan, OddsStage, refusal, simulate, summarize


def _item(item_id: int, teams: Iterable[int], kind: StageItemType = StageItemType.GROUP, order: int = 0) -> Any:
    inputs = [
        SimpleNamespace(slot=i, team_id=t, input_type=StageItemInputType.FINAL, seat_source="flow")
        for i, t in enumerate(teams, 1)
    ]
    return SimpleNamespace(id=item_id, type=kind, order=order, inputs=inputs)


def _stage(stage_type: StageType, *items: Any, stage_id: int = 1, **settings: Any) -> Any:
    defaults: dict[str, Any] = {
        "tournament_id": 1,
        "order": stage_id,
        "max_rounds": 5,
        "seed_ranking": "slot",
        "de_grand_final_type": "no_reset",
        "third_place_match": False,
        "best_of_default": 3,
        "round_best_of": [],
    }
    unset = (
        "ranking_preset", "tiebreak_order", "win_points", "draw_points", "loss_points", "swiss_bye_points",
        "swiss_qualify_wins", "swiss_eliminate_losses", "bracket_template", "best_of_final", "best_of_swiss_qualify",
        "best_of_swiss_eliminate",
    )  # fmt: skip
    return SimpleNamespace(
        id=stage_id, stage_type=stage_type, items=list(items), **(dict.fromkeys(unset) | defaults | settings)
    )


def _encounter(
    encounter_id: int,
    round_number: int,
    teams: Sequence[int | None],
    score: tuple[int, int] | None = None,
    *,
    item: int | None = None,
    third_place: bool = False,
) -> StageEncounter:
    home, away = score or (0, 0)
    places = (None, None) if score is None else (1 if home >= away else 2, 1 if away >= home else 2)
    seats = tuple(
        Seat(team, slot, float(won), place)
        for slot, (team, won, place) in enumerate(zip(teams, (home, away), places, strict=True), 1)
        if team is not None
    )
    return StageEncounter(encounter_id, round_number, 1, item, score is not None, seats, third_place)


def _drawn(
    stage: Any,
    teams: Sequence[int],
    lower: Sequence[int] = (),
    *,
    first_id: int = 1,
    best_of: int = 3,
    **options: Any,
) -> OddsStage:
    """The stage with the matches its format gives, as production stores them, nothing played."""
    skeleton = generate_bracket(
        stage.stage_type, list(teams), lower_bracket_team_ids=list(lower), third_place_match=stage.third_place_match
    )
    third = skeleton.third_place_ids
    item = stage.items[0].id if stage.stage_type == StageType.ROUND_ROBIN else None
    return OddsStage(
        stage,
        encounters=[
            _encounter(first_id + p.local_id, p.round_number, p.team_ids, item=item, third_place=p.local_id in third)
            for p in skeleton.pairings
        ],
        best_of={first_id + p.local_id: best_of for p in skeleton.pairings},
        links=[
            OddsLink(first_id + e.source_local_id, e.source_position, first_id + e.target_local_id, e.target_slot)
            for e in skeleton.advancement_edges
        ],
        **options,
    )


def _after(one: OddsStage, match: StageEncounter, score: tuple[int, int]) -> OddsStage:
    """The stage once this match is finished: its teams move on along the links, as production moves them."""
    teams = [seat.team_id for seat in match.seats]
    order = teams if score[0] > score[1] else teams[::-1]
    done = {match.id: _encounter(match.id, match.round, teams, score, third_place=match.third_place)}
    for link in one.links:
        if link.source_id == match.id:
            target = done.get(link.target_id) or next(e for e in one.encounters if e.id == link.target_id)
            seat = Seat(order[link.source_position - 1], link.target_slot, 0.0, None)
            done[target.id] = replace(target, seats=tuple(sorted((*target.seats, seat), key=lambda s: s.slot)))
    return replace(one, encounters=[done.get(e.id, e) for e in one.encounters])


def _plan(teams: Iterable[int], *stages: OddsStage, nodes=(), edges=(), formations: Mapping | None = None) -> OddsPlan:
    rows = [SimpleNamespace(id=team, avg_sr=0.0, total_sr=0) for team in teams]
    return OddsPlan(rows, stages, nodes, edges, formations or {})


def _node(node_id: int, kind: FlowNodeKind, stage: Any = None, **config: Any) -> FlowNodeSpec:
    return FlowNodeSpec(node_id, kind, config, stage and stage.id, stage and stage.stage_type)


def _wire(*edges: tuple[int, str, int, str]) -> list[FlowEdgeSpec]:
    return [FlowEdgeSpec(i, *edge) for i, edge in enumerate(edges, 1)]


def _places(plan: OddsPlan, *, sims: int = 400, seed: int = 1, strengths: Sequence[float] | None = None) -> np.ndarray:
    n = len(plan.teams)
    mean = np.zeros(n) if strengths is None else np.array(strengths, dtype=float)
    return simulate(plan, mean, np.eye(n) * 1e-12, sims=sims, seed=seed)


def _finished() -> OddsPlan:
    """Six teams, a round robin and a playoff of its top four with a third-place match, all played."""
    group = _stage(StageType.ROUND_ROBIN, _item(10, range(1, 7)), stage_id=1)
    pairs = list(itertools.combinations(range(1, 7), 2))  # the lower number always wins
    rounds = {
        frozenset(p.team_ids): p.round_number for p in generate_bracket(group.stage_type, [*range(1, 7)]).pairings
    }
    played = [
        _encounter(i, rounds[frozenset(pair)], pair, (2, i % 2), item=10) for i, pair in enumerate(pairs, start=100)
    ]
    playoff = _stage(
        StageType.SINGLE_ELIMINATION, _item(20, (1, 2, 3, 4), StageItemType.SINGLE_BRACKET), stage_id=2,
        third_place_match=True,
    )  # fmt: skip
    results = [
        _encounter(1, 1, (1, 4), (0, 2)),
        _encounter(2, 1, (2, 3), (2, 0)),
        _encounter(3, 2, (4, 2), (2, 1)),
        _encounter(4, 2, (1, 3), (1, 2), third_place=True),
    ]
    return _plan(range(1, 7), OddsStage(group, encounters=played), OddsStage(playoff, encounters=results))


def test_a_finished_tournament_has_one_outcome() -> None:
    places = _places(_finished(), sims=20)
    # The playoff first, then the group: tournament-service's test holds the same order against its own standings.
    assert (places == [4, 2, 3, 1, 5, 6]).all()
    assert refusal(_finished()) is None


def test_equal_teams_have_equal_title_chances() -> None:
    teams = range(1, 9)
    stage = _stage(StageType.DOUBLE_ELIMINATION, _item(1, teams, StageItemType.BRACKET_UPPER))
    places = _places(_plan(teams, _drawn(stage, teams)), sims=2000)
    error = (1 / 8 * 7 / 8 / 2000) ** 0.5
    assert np.abs((places == 1).mean(axis=0) - 1 / 8).max() < 4 * error
    # Every simulation gives the places a double elimination of eight has.
    assert {tuple(sorted(row)) for row in places.tolist()} == {(1, 2, 3, 4, 5, 5, 7, 7)}


def test_the_stronger_team_wins_more_often_and_a_series_is_its_maps() -> None:
    stage = _stage(StageType.SINGLE_ELIMINATION, _item(1, (1, 2), StageItemType.SINGLE_BRACKET))
    p = 1 / (1 + np.exp(-1.0))
    for best_of, chance in ((1, p), (2, p * p / (p * p + (1 - p) ** 2)), (3, p * p * (3 - 2 * p))):
        plan = _plan((1, 2), _drawn(stage, (1, 2), best_of=best_of))
        won = (_places(plan, sims=4000, strengths=(1.0, 0.0)) == 1).mean(axis=0)[0]
        assert won == pytest.approx(chance, abs=4 * 0.5 / 4000**0.5), best_of


def test_a_drawn_best_of_two_and_a_bye_pay_what_the_stage_says(monkeypatch) -> None:
    teams = range(1, 6)
    stage = _stage(
        StageType.SWISS, _item(1, teams), max_rounds=3, best_of_default=2, win_points=3.0, draw_points=1.0,
        loss_points=0.0, swiss_bye_points=2.0,
    )  # fmt: skip
    tables = []
    rank_group = odds.rank_group

    def spy(*args: Any, for_pairing: bool = False, **options: Any) -> Any:
        table = rank_group(*args, for_pairing=for_pairing, **options)
        if not for_pairing:
            tables.append(table)
        return table

    monkeypatch.setattr(odds, "rank_group", spy)
    _places(_plan(teams, OddsStage(stage)), sims=200)
    rows = [row for table in tables for row in table]
    assert all(row.points == 3 * row.wins + row.draws + 2 * row.byes for row in rows)
    assert all(row.matches + row.byes == 3 and row.byes <= 1 for row in rows)
    assert all(sum(row.byes for row in table) == 3 for table in tables)
    assert sum(row.draws for row in rows) / sum(row.matches for row in rows) == pytest.approx(0.5, abs=0.05)


def _groups_into_playoff(**filter_config: Any) -> tuple[OddsPlan, list[int], list[int]]:
    """2 x 13 Swiss teams of which each group sends four, the top two of them into the upper bracket."""
    a, b = list(range(1, 14)), list(range(14, 27))
    swiss = _stage(StageType.SWISS, _item(1, a), _item(2, b, order=1), stage_id=1, best_of_default=2)
    playoff = _stage(StageType.DOUBLE_ELIMINATION, stage_id=2, seed_ranking="cross")
    nodes = [
        _node(1, FlowNodeKind.STAGE, swiss),
        _node(2, FlowNodeKind.FILTER, mode="per_item_top", n=4, upper=2, **filter_config),
        _node(3, FlowNodeKind.STAGE, playoff),
    ]
    edges = _wire((1, "ranking", 2, "ranking"), (2, "passed", 3, "participants"))
    stages = OddsStage(swiss, status="live"), OddsStage(playoff, status="draft")
    return _plan([*a, *b], *stages, nodes=nodes, edges=edges), a, b


def test_a_filter_seats_exactly_its_teams_in_their_brackets(monkeypatch) -> None:
    plan, a, b = _groups_into_playoff()
    seen: list[tuple[dict, dict]] = []
    seats = odds._Game._seats
    stage_rows = odds._Game._stage_rows
    tables: list[dict[int, tuple[int, int]]] = []

    def spy_rows(self: Any, one: OddsStage, table: Any) -> Any:
        if one.stage.id == 1:
            tables.append({team.team_id: (scope, place) for scope, place, team in table.rows})
        return stage_rows(self, one, table)

    def spy_seats(self: Any, one: OddsStage, outputs: Any) -> Any:
        halves = seats(self, one, outputs)
        seen.append((tables[-1], halves))
        return halves

    monkeypatch.setattr(odds._Game, "_seats", spy_seats)
    monkeypatch.setattr(odds._Game, "_stage_rows", spy_rows)
    assert refusal(plan) is None
    places = _places(plan, sims=50)
    assert len(seen) == 51
    for table, halves in seen:
        assert {table[team] for team in halves[-1]} == {(1, 1), (1, 2), (2, 1), (2, 2)}
        assert {table[team] for team in halves[-2]} == {(1, 3), (1, 4), (2, 3), (2, 4)}
        assert len({*halves[-1], *halves[-2]}) == 8
    # Four upper and four lower starters: 1, 2, 3, 4, two 5th, two 7th; everybody else in the group's order.
    assert {tuple(sorted(row)) for row in places.tolist()} == {(1, 2, 3, 4, 5, 5, 7, 7, *range(9, 27))}
    assert (np.sort(places[:, : len(a)] <= 8, axis=1).sum(axis=1) == 4).all()


def _before_the_grand_final(reset: str) -> OddsPlan:
    """Four teams with everything played but the Grand Final, slot 1 of which the upper bracket's winner has."""
    stage = _stage(
        StageType.DOUBLE_ELIMINATION, _item(1, (1, 2, 3, 4), StageItemType.BRACKET_UPPER), de_grand_final_type=reset
    )
    drawn = _drawn(stage, (1, 2, 3, 4))
    seats = {e.id: {seat.slot: seat.team_id for seat in e.seats} for e in drawn.encounters}
    encounters = []
    for e in drawn.encounters:
        teams = seats[e.id][1], seats[e.id][2]
        is_final = e.round == 3
        encounters.append(_encounter(e.id, e.round, teams, None if is_final else (2, 0)))
        for link in drawn.links:
            if link.source_id == e.id:
                seats[link.target_id][link.target_slot] = teams[link.source_position - 1]
    return _plan((1, 2, 3, 4), replace(drawn, encounters=encounters))


def test_the_upper_finalist_who_loses_the_grand_final_plays_a_second_one() -> None:
    final = _before_the_grand_final("no_reset").stages[0].encounters[-1]
    upper, lower = (seat.team_id - 1 for seat in final.seats)
    margin = 4 * 0.5 / 4000**0.5
    single, double = (
        (_places(_before_the_grand_final(reset), sims=4000) == 1).mean(axis=0) for reset in ("no_reset", "with_reset")
    )
    assert single[[upper, lower]] == pytest.approx([1 / 2, 1 / 2], abs=margin)
    assert double[[upper, lower]] == pytest.approx([3 / 4, 1 / 4], abs=margin)  # the upper finalist has to lose twice
    assert (np.sort(_places(_before_the_grand_final("with_reset")), axis=1) == [1, 2, 3, 4]).all()


@pytest.mark.parametrize("linked", [True, False], ids=["linked", "imported without links"])
@pytest.mark.parametrize(
    ("stage_type", "settings", "sizes"),
    [
        (StageType.SINGLE_ELIMINATION, {}, [(6, 0), (13, 0)]),
        (StageType.SINGLE_ELIMINATION, {"third_place_match": True}, [(6, 0), (8, 0)]),
        (StageType.DOUBLE_ELIMINATION, {}, [(6, 0), (13, 0), (4, 8), (2, 6)]),
        (StageType.DOUBLE_ELIMINATION, {"de_grand_final_type": "with_reset"}, [(6, 0), (13, 0), (4, 8), (2, 6)]),
    ],
    ids=["single", "bronze", "double", "double with a reset"],
)
def test_a_bracket_has_honest_odds_after_every_match(
    stage_type: StageType, settings: dict[str, Any], sizes: list[tuple[int, int]], linked: bool
) -> None:
    """A finished match leads nowhere for the simulator, its teams already sit in the next one. What is left to play
    still comes after everything its teams played: a Grand Final of round 3 after a lower final of round -5."""
    for upper, lower in sizes:
        _replay(stage_type, settings, upper, lower, linked=linked)


def _replay(stage_type: StageType, settings: dict[str, Any], upper: int, lower: int, *, linked: bool) -> None:
    ids = [*range(1, upper + lower + 1)]
    stage = _stage(
        stage_type,
        _item(1, ids[:upper], StageItemType.BRACKET_UPPER),
        _item(2, ids[upper:], StageItemType.BRACKET_LOWER, order=1),
        **settings,
    )
    one = _drawn(stage, ids[:upper], ids[upper:])
    rng = random.Random(len(ids))
    final = max(one.best_of)
    while True:
        left = [e for e in one.encounters if not e.completed]
        # Without links only the last match can be played out: nothing says where its winner would go.
        if linked or len(left) <= 1:
            places = _places(_plan(ids, one if linked else replace(one, links=[])), sims=30)
            assert ((places == 1).sum(axis=1) == 1).all()
            assert len({tuple(sorted(row)) for row in places.tolist()}) == 1
        if len(left) == 1 and not left[0].third_place:
            finalists = {seat.team_id for seat in left[0].seats}
            assert {ids[i] for i in np.flatnonzero((places == 1).any(axis=0))} == finalists
        if not left:
            break
        match = next(e for e in left if len(e.seats) == 2)
        one = _after(one, match, rng.choice([(2, 0), (0, 2)]))
        if len(left) == 1 and match.id <= final and _won_by_the_lower_champion(one, match.id):
            again = _encounter(final + 1, match.round + 1, [seat.team_id for seat in match.seats])
            links = [*one.links, OddsLink(final, 1, final + 1, 1), OddsLink(final, 2, final + 1, 2)]
            one = replace(one, encounters=[*one.encounters, again], links=links, best_of=one.best_of | {final + 1: 3})


def _won_by_the_lower_champion(one: OddsStage, match_id: int) -> bool:
    return one.stage.de_grand_final_type == "with_reset" and one.encounters[-1].winner() == next(
        seat.team_id for e in one.encounters if e.id == match_id for seat in e.seats if seat.slot == 2
    )


@pytest.mark.parametrize("ids", [(1, 2, 3, 4), (4, 3, 2, 1)])
def test_a_tie_at_the_cut_is_a_coin_toss_whatever_the_ids(ids: tuple[int, ...]) -> None:
    """Nobody can be told apart in a finished group of draws, and only two go through."""
    group = _stage(StageType.ROUND_ROBIN, _item(1, ids), stage_id=1)
    skeleton = generate_bracket(StageType.ROUND_ROBIN, list(ids))
    played = [_encounter(i, p.round_number, p.team_ids, (1, 1), item=1) for i, p in enumerate(skeleton.pairings, 1)]
    final = _stage(StageType.SINGLE_ELIMINATION, stage_id=2)
    plan = _plan(
        ids,
        OddsStage(group, status="completed", encounters=played),
        OddsStage(final, status="draft"),
        nodes=[
            _node(1, FlowNodeKind.STAGE, group),
            _node(2, FlowNodeKind.FILTER, mode="top", n=2),
            _node(3, FlowNodeKind.STAGE, final),
        ],
        edges=_wire((1, "ranking", 2, "ranking"), (2, "passed", 3, "participants")),
    )
    through = (_places(plan, sims=2000) <= 2).mean(axis=0)
    assert through == pytest.approx([1 / 2] * 4, abs=4 * 0.5 / 2000**0.5)


def test_what_has_no_honest_odds() -> None:
    groups, _, _ = _groups_into_playoff()
    swiss, playoff = groups.stages
    assert refusal(groups) is None

    ffa = OddsStage(_stage(StageType.FFA_LEAGUE, _item(1, (1, 2, 3))))
    assert refusal(_plan((1, 2, 3), ffa)) == "unsupported"
    assert refusal(replace(groups, stages=[replace(swiss, duels=False), playoff])) == "unsupported"
    aggregate = _node(9, FlowNodeKind.AGGREGATE, unit="teams", score={"preset": "stage_points"}, mode="sum_all")
    assert refusal(replace(groups, nodes=[*groups.nodes, aggregate])) == "unsupported"
    people = OddsStage(_stage(StageType.INDIVIDUAL_SWISS, stage_id=3), status="live")
    assert refusal(replace(groups, stages=[people, *groups.stages])) == "unsupported"

    # The second stage is neither wired nor seated: its teams are named later.
    unwired = replace(groups, edges=())
    assert refusal(unwired) == "waiting"
    seated = replace(playoff, stage=_stage(
        StageType.DOUBLE_ELIMINATION, _item(3, (1, 2, 14, 15), StageItemType.BRACKET_UPPER), stage_id=2
    ), status="ready")  # fmt: skip
    assert refusal(replace(unwired, stages=[swiss, seated])) is None
    # An organizer chooses who goes through, and has not.
    by_hand = [_node(2, FlowNodeKind.FILTER, mode="manual") if n.id == 2 else n for n in groups.nodes]
    assert refusal(replace(groups, nodes=by_hand)) == "waiting"
    chosen = [
        _node(2, FlowNodeKind.FILTER, mode="manual", manual=[1, 2, 14, 15]) if n.id == 2 else n for n in groups.nodes
    ]
    assert refusal(replace(groups, nodes=chosen)) is None

    # A bracket whose later matches say nowhere where their teams come from.
    teams = range(1, 5)
    stage = _stage(StageType.SINGLE_ELIMINATION, _item(1, teams, StageItemType.SINGLE_BRACKET))
    assert refusal(_plan(teams, replace(_drawn(stage, teams), links=[]))) == "unsupported"


def test_a_place_is_certain_exactly_when_every_simulation_agrees() -> None:
    teams = (1, 2, 3, 4)
    stage = _stage(StageType.SINGLE_ELIMINATION, _item(1, teams, StageItemType.SINGLE_BRACKET))
    drawn = _drawn(stage, teams)
    played = [_encounter(e.id, e.round, [seat.team_id for seat in e.seats], (2, 0)) if e.id == 1 else e
              for e in drawn.encounters]  # fmt: skip
    loser = played[0].seats[1].team_id
    places = _places(_plan(teams, replace(drawn, encounters=played)))
    rows = summarize(places, teams)
    assert [row["place"] for row in rows] == [3 if row["team_id"] == loser else None for row in rows]
    assert [row["title"] > 0 for row in rows] == [row["team_id"] != loser for row in rows]
    assert sum(row["title"] for row in rows) == pytest.approx(1)
    finalist = played[0].seats[0].team_id
    assert {row["team_id"]: (row["place_low"], row["place_high"]) for row in rows} == {
        team: (3, 3) if team == loser else (1, 2) if team == finalist else (1, 3) for team in teams
    }


def test_an_unfinished_series_is_never_read_and_a_seed_gives_one_answer() -> None:
    plan, _, _ = _groups_into_playoff()
    swiss = plan.stages[0]
    first = [_encounter(i, 1, (i, i + 6), item=1) for i in range(1, 7)]
    first += [_encounter(20 + i, 1, (13 + i, 19 + i), item=2) for i in range(1, 7)]
    byes = {1: [(13, 1)], 2: [(26, 1)]}

    def with_scores(home: float) -> OddsPlan:
        encounters = [replace(e, seats=(replace(e.seats[0], score=home, placement=1), e.seats[1])) for e in first]
        stage = replace(swiss, encounters=encounters, best_of={e.id: 2 for e in first}, byes=byes)
        return replace(plan, stages=[stage, plan.stages[1]])

    clean = _places(with_scores(0.0), sims=60, seed=5)
    assert (clean == _places(with_scores(1.0), sims=60, seed=5)).all()
    assert (clean != _places(with_scores(0.0), sims=60, seed=6)).any()
    # A run that is stopped gives the first simulations of the whole one.
    assert (clean[:40] == _places(with_scores(0.0), sims=40, seed=5)).all()


def _group_and_final(scores: dict[tuple[int, int], tuple[int, int]], *, preview: OddsStage) -> OddsPlan:
    """A finished round robin whose top two go to a final that is still a draft."""
    teams = sorted({team for pair in scores for team in pair})
    group = _stage(StageType.ROUND_ROBIN, _item(1, teams), stage_id=1)
    played = [_encounter(i, i, pair, score, item=1) for i, (pair, score) in enumerate(scores.items(), 1)]
    return _plan(
        teams,
        OddsStage(group, status="completed", encounters=played),
        preview,
        nodes=[
            _node(1, FlowNodeKind.STAGE, group),
            _node(2, FlowNodeKind.FILTER, mode="top", n=2),
            _node(3, FlowNodeKind.STAGE, preview.stage),
        ],
        edges=_wire((1, "ranking", 2, "ranking"), (2, "passed", 3, "participants")),
    )


@pytest.mark.parametrize("stage_type", [StageType.SINGLE_ELIMINATION, StageType.ROUND_ROBIN])
def test_a_stage_taken_back_to_draft_is_seated_again_from_the_corrected_group(stage_type: StageType) -> None:
    """Teams 1 and 2 were seated and drawn; a correction then put 3 above 2."""
    kind = StageItemType.GROUP if stage_type == StageType.ROUND_ROBIN else StageItemType.SINGLE_BRACKET
    final = _stage(stage_type, _item(2, (1, 2), kind), stage_id=2)
    preview = _drawn(final, (1, 2), first_id=50, best_of=1, status="draft")
    corrected = {(1, 2): (2, 0), (1, 3): (2, 0), (2, 3): (0, 2)}
    places = _places(_group_and_final(corrected, preview=preview), strengths=(1.0, 0.0, 0.0), sims=2000)
    assert (places[:, 1] == 3).all()
    # Still the one map the organizer set for the drawn match.
    assert (places[:, 0] == 1).mean() == pytest.approx(1 / (1 + np.exp(-1.0)), abs=4 * 0.5 / 2000**0.5)

    # An import names its own seats, and three teams do not fit a bracket drawn for two.
    kept = _group_and_final(corrected, preview=replace(preview, imported=True))
    assert (_places(kept)[:, 2] == 3).all()
    grown = _group_and_final(corrected, preview=preview)
    top_three = [_node(2, FlowNodeKind.FILTER, mode="top", n=3) if n.id == 2 else n for n in grown.nodes]
    assert refusal(replace(grown, nodes=top_three)) == "waiting"


def test_an_empty_leaderboard_crowns_nobody() -> None:
    stage = _stage(StageType.ROUND_ROBIN, _item(1, (1, 2)))
    played = OddsStage(stage, status="completed", encounters=[_encounter(1, 1, (1, 2), (2, 0), item=1)])

    def board(**config: Any) -> OddsPlan:
        nodes = [
            _node(1, FlowNodeKind.STAGE, stage),
            _node(2, FlowNodeKind.FILTER, **config),
            _node(3, FlowNodeKind.LEADERBOARD),
        ]
        edges = _wire((1, "ranking", 2, "ranking"), (2, "passed", 3, "ranking"))
        return _plan((1, 2), played, nodes=nodes, edges=edges)

    assert refusal(board(mode="manual")) == "waiting"  # the organizer has chosen nobody yet
    assert refusal(board(mode="swiss_status", swiss_status="qualified")) == "waiting"
    assert _places(board(mode="manual", manual=[2]), sims=5).tolist() == [[2, 1]] * 5

    # The flow leaves a merge pending while any of its inputs is empty, and with it the board behind it.
    plan = board(mode="swiss_status", swiss_status="qualified")
    merged = replace(
        plan,
        nodes=[*plan.nodes, _node(4, FlowNodeKind.MERGE)],
        edges=_wire(
            (1, "ranking", 2, "ranking"), (1, "ranking", 4, "a"), (2, "passed", 4, "b"), (4, "merged", 3, "ranking")
        ),
    )
    assert refusal(merged) == "waiting"


def test_a_bracket_whose_size_the_results_decide_has_to_wait() -> None:
    """One best-of-two round, a win qualifies: nobody, one, two teams go through, or both matches are drawn."""
    swiss = _stage(StageType.SWISS, _item(1, (1, 2, 3, 4)), max_rounds=1, best_of_default=2, swiss_qualify_wins=1)
    playoff = _stage(StageType.SINGLE_ELIMINATION, stage_id=2)
    plan = _plan(
        (1, 2, 3, 4),
        OddsStage(swiss, status="live"),
        OddsStage(playoff, status="draft"),
        nodes=[
            _node(1, FlowNodeKind.STAGE, swiss),
            _node(2, FlowNodeKind.FILTER, mode="swiss_status", swiss_status="qualified"),
            _node(3, FlowNodeKind.STAGE, playoff),
        ],
        edges=_wire((1, "ranking", 2, "ranking"), (2, "passed", 3, "participants")),
    )
    with pytest.raises(NoOdds) as refused:
        _places(plan)
    assert refused.value.status == "waiting"
    # A match that cannot be drawn always sends two.
    swiss.best_of_default = 3
    assert refusal(plan) is None
    assert {tuple(sorted(row)) for row in _places(plan).tolist()} == {(1, 2, 3, 4)}


def test_a_real_tie_shares_the_place_and_only_a_cut_breaks_it() -> None:
    def board(teams: Sequence[int], *, cut: int | None = None) -> OddsPlan:
        stage = _stage(StageType.ROUND_ROBIN, _item(1, teams), best_of_default=2)
        nodes = [_node(1, FlowNodeKind.STAGE, stage), _node(2, FlowNodeKind.LEADERBOARD)]
        edges = [(1, "ranking", 2, "ranking")]
        stages = [_drawn(stage, teams, best_of=2, status="live")]
        if cut is not None:
            final = _stage(StageType.SINGLE_ELIMINATION, stage_id=2)
            stages.append(OddsStage(final, status="draft"))
            nodes += [_node(3, FlowNodeKind.FILTER, mode="top", n=cut), _node(4, FlowNodeKind.STAGE, final)]
            edges += [(1, "ranking", 3, "ranking"), (3, "passed", 4, "participants")]
        return _plan(teams, *stages, nodes=nodes, edges=_wire(*edges))

    places = _places(board((1, 2)), sims=4000)
    assert {tuple(row) for row in places.tolist()} == {(1, 1), (1, 2), (2, 1)}
    assert (places == 1).mean(axis=0) == pytest.approx([3 / 4] * 2, abs=4 * 0.5 / 4000**0.5)

    # Four teams, two of which go on: a tie across the line is broken there, one on either side of it stands.
    rows = {tuple(sorted(row)) for row in _places(board((1, 2, 3, 4), cut=2), sims=2000).tolist()}
    assert (1, 1, 3, 3) in rows
    assert all(sum(place <= 2 for place in row) == 2 for row in rows)


def test_the_final_of_a_two_team_double_elimination_is_not_a_leftover_reset() -> None:
    """Winner and loser of the opener both go to the Grand Final, as both finalists go to a second one."""
    p = 1 / (1 + np.exp(-1.0))
    best_of_five = p**3 * (1 + 3 * (1 - p) + 6 * (1 - p) ** 2)
    for reset in ("no_reset", "with_reset"):
        stage = _stage(
            StageType.DOUBLE_ELIMINATION, _item(1, (1, 2), StageItemType.BRACKET_UPPER), de_grand_final_type=reset
        )
        drawn = _drawn(stage, (1, 2))
        plan = _plan((1, 2), replace(drawn, best_of={1: 1, 2: 5}))
        won = (_places(plan, sims=4000, strengths=(1.0, 0.0)) == 1).mean(axis=0)[0]
        assert won == pytest.approx(best_of_five, abs=4 * 0.5 / 4000**0.5), reset

    # The second Grand Final of a first one that was taken back is a leftover: it is played or not, as that one ends.
    final = _before_the_grand_final("with_reset")
    drawn = final.stages[0]
    last = drawn.encounters[-1].id
    leftover = replace(
        drawn,
        encounters=[*drawn.encounters, _encounter(99, 4, (None, None))],
        best_of={**drawn.best_of, 99: 3},
        links=[*drawn.links, OddsLink(last, 1, 99, 1), OddsLink(last, 2, 99, 2)],
    )
    assert (_places(replace(final, stages=[leftover])) == _places(final)).all()


def test_a_run_out_of_time_gives_what_it_has_or_says_that_it_is_too_little(monkeypatch) -> None:
    plan, _, _ = _groups_into_playoff()
    clock = iter(range(10**9))
    monkeypatch.setattr(odds.time, "monotonic", lambda: next(clock))  # a second passes at every look

    def run(deadline: float) -> np.ndarray:
        nonlocal clock
        clock = iter(range(10**9))
        return simulate(plan, np.zeros(26), np.eye(26), sims=400, seed=1, deadline=deadline)

    whole = run(10**9)
    looks = next(clock) - 1
    assert len(whole) == 400
    part = run(looks * 3 // 4)
    assert odds.MIN_SIMS <= len(part) < 400
    assert (part == whole[: len(part)]).all()
    for deadline in (looks // 4, 3, 0):  # also inside the very first simulation
        with pytest.raises(NoOdds) as refused:
            run(deadline)
        assert refused.value.status == "failed"
    clock = iter(range(10**9))
    assert refusal(plan, deadline=3) == "failed"


def test_a_match_seated_before_its_feeder_is_played_is_no_bracket_to_simulate() -> None:
    """Tournament 117 on the dev stand: the playoff was taken back to before its start and kept the teams that had gone
    through. Every match looked seated, so one finalist took the title or fell to 7th, and nobody won in a third of the
    runs. Production empties those seats with the result and refuses another team in a taken one."""
    upper, lower = (1, 2, 3, 4), tuple(range(5, 13))
    stage = _stage(
        StageType.DOUBLE_ELIMINATION,
        _item(1, upper, StageItemType.BRACKET_UPPER),
        _item(2, lower, StageItemType.BRACKET_LOWER, order=1),
    )
    fresh = _drawn(stage, upper, lower)
    states = [fresh]
    while left := [e for e in states[-1].encounters if not e.completed]:
        states.append(_after(states[-1], next(e for e in left if len(e.seats) == 2), (2, 0)))
    full = {e.id: tuple(replace(s, score=0.0, placement=None) for s in e.seats) for e in states[-1].encounters}

    def bracket(finished: int, *, leftovers: bool) -> OddsPlan:
        one = states[finished]
        if leftovers:
            one = replace(one, encounters=[e if e.completed else replace(e, seats=full[e.id]) for e in one.encounters])
        return _plan((*upper, *lower), one)

    for finished in (0, 3, 6):
        places = _places(bracket(finished, leftovers=False), sims=200)
        assert ((places == 1).sum(axis=1) == 1).all()
        assert len({tuple(sorted(row)) for row in places.tolist()}) == 1
        assert refusal(bracket(finished, leftovers=True)) == "waiting"
    assert refusal(bracket(len(states) - 1, leftovers=True)) is None


def test_a_run_that_does_not_give_everybody_one_place_is_no_answer() -> None:
    """Somebody seated team 1 in both semifinals: one of its two places would overwrite the other."""
    stage = _stage(StageType.SINGLE_ELIMINATION, _item(1, (1, 2, 3, 4), StageItemType.SINGLE_BRACKET))
    drawn = _drawn(stage, (1, 2, 3, 4))
    twice = [
        replace(e, seats=(replace(e.seats[0], team_id=1), e.seats[1])) if e.round == 1 else e for e in drawn.encounters
    ]
    broken = _plan((1, 2, 3, 4), replace(drawn, encounters=twice))
    assert refusal(broken) == "failed"
    with pytest.raises(NoOdds, match="place") as refused:
        _places(broken)
    assert refused.value.status == "failed"

    # A finished bracket without a champion: an old import lost one of its finalists.
    lost = [_encounter(1, 1, (1, 4), (2, 0)), _encounter(2, 1, (2, 3), (2, 0)), _encounter(3, 2, (None, 2), (2, 0))]
    broken = OddsStage(stage, status="completed", encounters=lost)
    assert refusal(_plan((1, 2, 3, 4), broken)) == "failed"
    # A sound parallel playoff does not speak for it.
    other = _stage(StageType.SINGLE_ELIMINATION, _item(2, (5, 6, 7, 8), StageItemType.SINGLE_BRACKET), stage_id=2)
    sound = _drawn(other, (5, 6, 7, 8), first_id=10)
    assert refusal(_plan(range(1, 9), sound)) is None
    assert refusal(_plan(range(1, 9), broken, sound)) == "failed"

    # A qualifier may end before its final: both finalists play on.
    qualifier = _stage(StageType.SINGLE_ELIMINATION, _item(1, (1, 2, 3, 4), StageItemType.SINGLE_BRACKET))
    semis = [_encounter(1, 1, (1, 4), (2, 0)), _encounter(2, 1, (2, 3), (2, 0)), _encounter(3, 2, (1, 2))]
    main = _stage(StageType.SINGLE_ELIMINATION, _item(2, (1, 2, 5, 6), StageItemType.SINGLE_BRACKET), stage_id=2)
    open_end = OddsStage(qualifier, status="completed", encounters=semis)
    final = _drawn(main, (1, 2, 5, 6), first_id=10)
    places = _places(_plan(range(1, 7), open_end, final))
    assert ((places == 1).sum(axis=1) == 1).all()
    # Seated by hand, without an edge, and the later playoff was made first.
    nodes = [_node(1, FlowNodeKind.STAGE, main), _node(2, FlowNodeKind.STAGE, qualifier)]
    assert refusal(_plan(range(1, 7), open_end, final, nodes=nodes)) is None
    assert refusal(_plan((1, 2, 3, 4), open_end)) == "failed"

    # A playoff that was called off before its first round ended leaves the title to the group.
    group, playoff = _finished().stages
    called_off = [playoff.encounters[0], *(replace(e, completed=False) for e in playoff.encounters[1:])]
    plan = _plan(range(1, 7), group, replace(playoff, status="completed", encounters=called_off))
    assert refusal(plan) is None
    assert (_places(plan, sims=5) == [1, 2, 3, 4, 5, 6]).all()
