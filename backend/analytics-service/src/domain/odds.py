"""The rest of a tournament, played out many times on its real bracket.

One simulation is one pass over the stages in flow order from the state the plan holds: finished series stand, drawn ones are
played, later Swiss rounds are paired and later stages seated by the engines that run the tournament
(``shared.domain.bracket``, ``.stage``, ``.stage_ranking``, ``.flow``). A series is its maps, each won with the chance the two
strengths give.

Only the result of a *finished* series is ever read. What cannot be known yet has no odds: :func:`refusal` and
:class:`NoOdds` say why.
"""

from __future__ import annotations

import logging
import math
import random
import time
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from itertools import groupby
from types import SimpleNamespace
from typing import Any, NamedTuple

import numpy as np

from shared.core.enums import FlowNodeKind, FlowNodeStatus, FlowUnit, StageItemInputType, StageItemType, StageType
from shared.domain.best_of import best_of_config, resolve_best_of
from shared.domain.bracket import (
    BracketSkeleton,
    BracketTemplate,
    SwissPairingImpossibleError,
    SwissStanding,
    SwissThresholds,
    generate_bracket,
    placeholder_seeds,
    swiss_round,
    template_to_skeleton,
)
from shared.domain.bracket.swiss import stage_max_rounds
from shared.domain.flow.compute import (
    ResultRow,
    _share_places,
    compute_filter,
    compute_leaderboard,
    compute_merge,
    compute_split,
)
from shared.domain.flow.config import FilterNodeConfig, parse_node_config
from shared.domain.flow.validate import FlowEdgeSpec, FlowNodeSpec, resolve_units, topological_order
from shared.domain.stage.pins import apply_pins
from shared.domain.stage.seeds import (
    SeatSource,
    SeedRanking,
    apply_seed_ranking,
    bracket_seeds,
    collect_item_team_ids,
    lower_bracket_item,
    plan_seats,
)
from shared.domain.stage_ranking import (
    ELIMINATION_STAGE_TYPES,
    GROUP_STAGE_TYPES,
    PLAYOFF_CALCULATORS,
    RankedStageTeam,
    Seat,
    StageEncounter,
    _pin_group_table,
    _tiebreak_order,
    rank_group,
)
from shared.domain.tournament_utils import sort_bracket_matches

__all__ = ("NoOdds", "OddsLink", "OddsPlan", "OddsStage", "refusal", "simulate", "summarize")

logger = logging.getLogger(__name__)

#: Fewer simulations than this are no answer.
MIN_SIMS = 200

#: One table of a stage: its item, ``None`` for a bracket or a stage without groups.
Scope = int | None


class OddsLink(NamedTuple):
    """Who finished at ``source_position`` of one match takes ``target_slot`` of another (``encounter_link``)."""

    source_id: int
    source_position: int
    target_id: int
    target_slot: int


@dataclass(frozen=True, slots=True)
class OddsStage:
    #: The stage with its items, their inputs and its round lengths, as the engines read it.
    stage: Any
    #: Its flow node's status; ``None`` without a node.
    status: str | None = None
    encounters: Sequence[StageEncounter] = ()
    #: The series length of each of them, by id.
    best_of: Mapping[int, int] = field(default_factory=dict)
    links: Sequence[OddsLink] = ()
    byes: Mapping[Scope, Sequence[tuple[int, int | None]]] = field(default_factory=dict)
    pins: Mapping[Scope, Mapping[int, int]] = field(default_factory=dict)
    #: Every match is a duel won by maps: two seats, no points per game.
    duels: bool = True
    #: Its seats came with an import and stay as they are.
    imported: bool = False

    @property
    def closed(self) -> bool:
        """The organizer completed it: whatever is still open will not be played."""
        return self.status == FlowNodeStatus.COMPLETED


@dataclass(frozen=True, slots=True)
class OddsPlan:
    #: ``id, avg_sr, total_sr`` of every team, in the order of the strengths and of the places.
    teams: Sequence[Any]
    stages: Sequence[OddsStage]
    nodes: Sequence[FlowNodeSpec] = ()
    edges: Sequence[FlowEdgeSpec] = ()
    #: The teams of every completed formation node, in its output order.
    formations: Mapping[int, Sequence[int]] = field(default_factory=dict)


class NoOdds(ValueError):
    """There is no honest answer; ``status`` is the one to store."""

    status: str


class _Waiting(NoOdds):
    """The plan does not say yet who plays."""

    status = "waiting"


class _Unsupported(NoOdds):
    """The bracket is not one this module can play out."""

    status = "unsupported"


class _OutOfTime(NoOdds):
    status = "failed"


class _Broken(NoOdds):
    """A run did not give every team one place and the title to one: the plan or this module is wrong."""

    status = "failed"


# --- One elimination bracket ---------------------------------------------------------------------------------

#: Where a slot's team comes from: ``(_TEAM, team id)``, ``(_SEED, index into the seeds)`` or ``(match index, 0 for its
#: winner / 1 for its loser)``.
_TEAM, _SEED = -1, -2
_Origin = tuple[int, int]


@dataclass(frozen=True, slots=True)
class _Match:
    round: int
    origins: tuple[_Origin, _Origin]
    best_of: int
    third_place: bool = False
    #: The slot that won a finished match.
    winner: int | None = None
    #: The slot of the lower bracket's champion in a Grand Final whose win calls for a second one.
    reset_slot: int | None = None
    #: The places of a loser / winner for whom this match is the last one; 0 = they play on.
    loser_place: int = 0
    winner_place: int = 0


def _in_play_order(matches: Sequence[tuple[Any, _Match]]) -> tuple[_Match, ...]:
    """``(key, match)`` pairs whose origins name keys, as matches after everything that feeds them, with indexes."""
    index = {key: i for i, (key, _) in enumerate(matches)}
    feeds = [(index[source], i) for i, (_, m) in enumerate(matches) for source, _ in m.origins if source in index]
    order = topological_order(range(len(matches)), feeds)
    if order is None:
        raise _Unsupported("the bracket's links form a cycle")
    place = {matches[old][0]: new for new, old in enumerate(order)}
    return tuple(
        replace(m, origins=tuple((place.get(source, source), value) for source, value in m.origins))
        for m in (matches[old][1] for old in order)
    )


def _with_places(stage_type: StageType, matches: tuple[_Match, ...]) -> tuple[_Match, ...]:
    """What the match somebody loses last says about their place, read off one finish of the bracket.

    The production calculator places a loser by the match alone, so once per bracket is enough.
    """
    finals: dict[int, int] = {}  # team -> index of its last match
    encounters: list[StageEncounter] = []
    results: list[tuple[int, int]] = []
    for i, m in enumerate(matches):
        pair = tuple(
            results[source][value] if source >= 0 else value if source == _TEAM else -(value + 1)
            for source, value in m.origins
        )
        side = m.winner if m.winner is not None else 1 - m.reset_slot if m.reset_slot is not None else 0
        results.append((pair[side], pair[1 - side]))
        finals |= dict.fromkeys(pair, i)
        seats = tuple(Seat(team, slot + 1, float(slot == side), 1 + (slot != side)) for slot, team in enumerate(pair))
        encounters.append(StageEncounter(i, m.round, None, None, True, seats, m.third_place))
    placed = {row.team_id: row.ranking for row in PLAYOFF_CALCULATORS[stage_type](sort_bracket_matches(encounters))}
    return tuple(
        replace(
            m,
            winner_place=placed[winner] if finals[winner] == i else 0,
            loser_place=placed[loser] if finals[loser] == i else 0,
        )
        for i, (m, (winner, loser)) in enumerate(zip(matches, results, strict=True))
    )


def _reset_slot(stage: Any, round_number: int, feeders: Iterable[tuple[int, int, int]], *, feeds: bool) -> int | None:
    """The slot of the lower champion when the match is a Grand Final that may need a second one.

    ``feeders`` are ``(round of the source, position it sends, slot)``; ``feeds``: the match already leads somewhere.
    """
    if stage.stage_type != StageType.DOUBLE_ELIMINATION or stage.de_grand_final_type != "with_reset":
        return None
    if feeds or round_number <= 0:
        return None
    return next((slot - 1 for source, position, slot in feeders if source < 0 and position == 1), None)


def _drawn_bracket(one: OddsStage, seeds: Sequence[int] | None = None) -> tuple[_Match, ...]:
    """The bracket the stage's encounters form. Raises when an open match has a seat nobody can fill.

    ``seeds``: the seated teams are only the holders of these seeds.
    """
    encounters = {e.id: e for e in one.encounters if len(e.seats) == 2 or not e.completed}
    incoming: defaultdict[int, dict[int, OddsLink]] = defaultdict(dict)
    for link in one.links:
        incoming[link.target_id][link.target_slot] = link
    # Matches the lower bracket's champion plays in: the one the upper bracket's plays in too is the Grand Final.
    finals = {
        link.target_id
        for link in one.links
        if link.source_position == 1 and link.source_id in encounters and encounters[link.source_id].round < 0
    }
    for target_id, seats in list(incoming.items()):
        sources = [link.source_id for link in seats.values()]
        # Both teams of a Grand Final meet again only in a second one (both of a two-team opener meet in the first).
        if len(sources) == 2 and sources[0] == sources[1] and sources[0] in finals and encounters[sources[0]].round > 0:
            if encounters[sources[0]].completed:
                continue
            # A second Grand Final left over from a result that was taken back: whether it is played is open again.
            encounters.pop(target_id, None)
            del incoming[target_id]
    links = [link for seats in incoming.values() for link in seats.values()]
    leads = {link.source_id for link in links}
    advances = {link.source_id for link in links if link.source_position == 1}
    last = max((e.round for e in encounters.values() if not e.third_place), default=0)
    matches = []
    # A finished match feeds nobody here, its teams already sit in the next one. So the finished come first: what is left
    # is then the last match of its teams, a Grand Final of round 3 after a lower final of round -5.
    for encounter in sorted(sort_bracket_matches(list(encounters.values())), key=lambda e: not e.completed):
        seated = {seat.slot: seat.team_id for seat in encounter.seats}
        winner = encounter.winner() if encounter.completed else None
        origins: list[_Origin] = []
        for slot in (1, 2):
            link = incoming[encounter.id].get(slot)
            if slot in seated and link is not None and link.source_id in encounters:
                if not encounters[link.source_id].completed:
                    # A result that is taken back empties the seats it filled: these were left behind, and no other team
                    # can take them.
                    raise _Waiting(f"encounter {encounter.id} is seated before encounter {link.source_id} is played")
            if slot in seated and seeds is not None:
                if seated[slot] not in seeds:
                    raise _Waiting(f"encounter {encounter.id} seats a team that is no seed")
                origins.append((_SEED, seeds.index(seated[slot])))
            elif slot in seated:
                origins.append((_TEAM, seated[slot]))
            elif link is not None and link.source_id in encounters and link.source_position in (1, 2):
                origins.append((link.source_id, link.source_position - 1))
            else:
                # Without links nothing says where the teams come from, and nothing ever will.
                raise (_Waiting if links else _Unsupported)(f"slot {slot} of encounter {encounter.id} waits for nobody")
        if winner is None and encounter.id not in advances and encounter.round != last and not encounter.third_place:
            raise _Unsupported(f"the winner of encounter {encounter.id} goes nowhere")
        reset_slot = None
        if winner is None:
            feeders = [
                (encounters[link.source_id].round, link.source_position, slot)
                for slot, link in incoming[encounter.id].items()
                if link.source_id in encounters
            ]
            reset_slot = _reset_slot(one.stage, encounter.round, feeders, feeds=encounter.id in leads)
        match = _Match(
            encounter.round,
            (origins[0], origins[1]),
            one.best_of[encounter.id],
            third_place=encounter.third_place,
            winner=None if winner is None else int(winner != seated[1]),
            reset_slot=reset_slot,
        )
        matches.append((encounter.id, match))
    return _with_places(one.stage.stage_type, _in_play_order(matches))


def _planned_bracket(one: OddsStage, upper: int, lower: int) -> tuple[_Match, ...]:
    """The bracket the stage will get for this many seeds: its template or the format's own.

    A preview drawn before the teams are known keeps its series lengths: seeding fills it instead of replacing it.
    """
    if upper + lower < 2:
        raise _Waiting("too few teams for a bracket")
    stage = one.stage
    if stage.bracket_template is not None:
        template = BracketTemplate.model_validate(stage.bracket_template)
        if (upper, lower) != (template.upper_seeds, template.lower_seeds):
            raise _Waiting("the custom bracket is drawn for another number of teams")
        skeleton: BracketSkeleton = template_to_skeleton(template)
    else:
        skeleton = generate_bracket(
            stage.stage_type,
            placeholder_seeds(upper),
            lower_bracket_team_ids=placeholder_seeds(lower, offset=upper),
            third_place_match=stage.third_place_match,
        )
    if not skeleton.pairings:
        raise _Waiting("too few teams for the upper bracket")
    if any(pairing.slot_count != 2 for pairing in skeleton.pairings):
        raise _Unsupported("a match of the custom bracket seats more than two teams")
    third = skeleton.third_place_ids
    final = max((p.round_number for p in skeleton.pairings if p.local_id not in third), default=0)
    lengths = best_of_config(stage)
    preview: defaultdict[int, list[int]] = defaultdict(list)
    for encounter in sorted(one.encounters, key=lambda e: e.id):
        preview[encounter.round].append(one.best_of[encounter.id])
    if Counter(p.round_number for p in skeleton.pairings) != {number: len(row) for number, row in preview.items()}:
        preview.clear()
    incoming = {(edge.target_local_id, edge.target_slot): edge for edge in skeleton.advancement_edges}
    round_of = {p.local_id: p.round_number for p in skeleton.pairings}
    leads = {edge.source_local_id for edge in skeleton.advancement_edges}
    seen: Counter[int] = Counter()
    matches = []
    for p in skeleton.pairings:
        origins: list[_Origin] = []
        feeders = []
        for slot, seed in enumerate(p.team_ids, 1):
            edge = incoming.get((p.local_id, slot))
            if seed is not None:
                origins.append((_SEED, -seed - 1))
            elif edge is not None:
                origins.append((edge.source_local_id, edge.source_position - 1))
                feeders.append((round_of[edge.source_local_id], edge.source_position, slot))
            else:
                raise _Waiting("a slot of the bracket has no source")
        bronze = p.local_id in third
        if preview:
            best_of = preview[p.round_number][seen[p.round_number]]
            seen[p.round_number] += 1
        else:
            best_of = resolve_best_of(lengths, p.round_number, is_final=p.round_number == final and not bronze)
        reset = _reset_slot(stage, p.round_number, feeders, feeds=p.local_id in leads)
        matches.append(
            (p.local_id, _Match(p.round_number, (origins[0], origins[1]), best_of, bronze, reset_slot=reset))
        )
    return _with_places(stage.stage_type, _in_play_order(matches))


# --- The whole tournament ------------------------------------------------------------------------------------


@dataclass(slots=True)
class _Table:
    """A stage's finished table: ``(scope, place, team)`` rows, a scope at a time."""

    rows: list[tuple[Scope, int, RankedStageTeam]]
    pinned: set[int]
    #: The order inside a tie group is not settled (:meth:`_Game._toss`).
    tied: bool = False


@dataclass(slots=True)
class _Scope:
    """One group: what is played, what is drawn and what is still to be paired."""

    id: Scope
    item: Any
    team_ids: list[int]
    played: list[StageEncounter]
    drawn: list[tuple[int, int, int, int]]  # round, home, away, best of
    byes: list[tuple[int, int | None]]


class _Game:
    """Everything one simulation needs, worked out once per plan."""

    def __init__(self, plan: OddsPlan, deadline: float) -> None:
        self.plan = plan
        self.deadline = deadline
        self.team_ids = [team.id for team in plan.teams]
        self.teams = {team.id: team for team in plan.teams}
        self.nodes = {node.id: node for node in plan.nodes}
        self.configs = {
            node.id: parse_node_config(node.kind, node.config)
            for node in plan.nodes
            if node.kind in (FlowNodeKind.FILTER, FlowNodeKind.SPLIT, FlowNodeKind.LEADERBOARD)
        }
        self.incoming: defaultdict[int, list[FlowEdgeSpec]] = defaultdict(list)
        for edge in sorted(plan.edges, key=lambda e: e.id):
            self.incoming[edge.target_node_id].append(edge)
        self.item_order = {item.id: item.order for one in plan.stages for item in one.stage.items}
        self.node_of = {node.stage_id: node.id for node in plan.nodes if node.stage_id is not None}
        order = topological_order(self.nodes, ((e.source_node_id, e.target_node_id) for e in plan.edges))
        if order is None:
            raise _Unsupported("the flow contains a cycle")
        rank = {node_id: i for i, node_id in enumerate(order)}
        self.stages = sorted(
            (one for one in plan.stages if one.stage.stage_type != StageType.INDIVIDUAL_SWISS),
            key=lambda one: (rank.get(self.node_of.get(one.stage.id, 0), -1), one.stage.order, one.stage.id),
        )
        self.sink = _sink(plan)
        self.waits = {one.stage.id for one in self.stages if not self._is_seated(one)}
        #: Stages whose table decides who goes on: a tie across a cut there is still to be broken.
        self.deciding = {
            self.nodes[node_id].stage_id
            for target in [*(self.node_of[stage_id] for stage_id in self.waits), *([self.sink] if self.sink else [])]
            for node_id in self._upstream(target)
        }
        #: How many teams each stage that waits gets, by group or half.
        self.sizes: dict[int, dict[Scope, int]] = {}
        #: Team -> the cuts that put only a part of its tie group through, and on which side of them it is.
        self.cuts: defaultdict[int, tuple[Any, ...]] = defaultdict(tuple)
        self.brackets: dict[tuple[int, int, int] | int, tuple[_Match, ...]] = {}
        self.settled: dict[int, _Table] = {}
        self.odds: dict[int, float] = {}
        self.rng = random.Random()

    def check_time(self) -> None:
        if time.monotonic() > self.deadline:
            raise _OutOfTime("the time is up")

    # Who is seated ----------------------------------------------------------------------------------------

    def _upstream(self, node_id: int) -> set[int]:
        """The nodes that decide ``node_id``'s input: back to the nearest stages and formations."""
        reached: set[int] = set()
        queue = [edge.source_node_id for edge in self.incoming[node_id]]
        while queue:
            if (node := queue.pop()) not in reached:
                reached.add(node)
                if self.nodes[node].kind not in (FlowNodeKind.STAGE, FlowNodeKind.FORMATION):
                    queue += [edge.source_node_id for edge in self.incoming[node]]
        return reached

    def _is_seated(self, one: OddsStage) -> bool:
        """Whether the stage's teams are known; ``False`` when its flow input will seat it. Raises when neither."""
        drawn = any(encounter.seats for encounter in one.encounters)
        if one.closed or (one.imported and drawn) or any(encounter.completed for encounter in one.encounters):
            return True
        inputs = [
            seat
            for item in one.stage.items
            for seat in item.inputs
            if seat.team_id is not None and seat.input_type != StageItemInputType.EMPTY
        ]
        node_id = self.node_of.get(one.stage.id)
        if node_id is None or not self.incoming[node_id] or one.status != FlowNodeStatus.DRAFT:
            if len(inputs) < 2 and not drawn:
                raise _Waiting(f"stage {one.stage.id} is neither wired nor seated")
            return True
        # Its move to ``ready`` seats the input around the seats set by hand and replaces the others, those of a stage
        # that was taken back included.
        by_hand = {seat.team_id for seat in inputs if seat.seat_source == "manual"}
        if by_hand:
            sources = [edge.source_node_id for edge in self.incoming[node_id]]
            if any(
                node not in self.plan.formations or not by_hand.issuperset(self.plan.formations[node])
                for node in sources
            ):
                raise _Waiting(f"stage {one.stage.id} is seated by hand, not completely")
            return True
        for upstream in self._upstream(node_id):
            node = self.nodes[upstream]
            if node.kind == FlowNodeKind.FORMATION and upstream not in self.plan.formations:
                raise _Waiting(f"formation {upstream} has no teams yet")
            self._assert_chosen(upstream)
        return False

    def _assert_chosen(self, node_id: int) -> None:
        config = self.configs.get(node_id)
        if isinstance(config, FilterNodeConfig) and config.mode == "manual" and not config.manual:
            raise _Waiting(f"filter {node_id} waits for the organizer's choice")

    def _seats(self, one: OddsStage, outputs: Mapping[tuple[int, str], list[ResultRow]]) -> dict[Scope, list[int]]:
        """Item -> its teams in slot order, as the stage's move to ``ready`` will seat them. A bracket's halves are
        ``-1`` (upper) and ``-2`` (lower): it gets both, whatever items it has now."""
        stage = one.stage
        edge = self.incoming[self.node_of[stage.id]][0]
        bracket = stage.stage_type in ELIMINATION_STAGE_TYPES
        items = stage.items
        if bracket:
            items = [
                SimpleNamespace(id=-1, order=0, type=StageItemType.BRACKET_UPPER),
                SimpleNamespace(id=-2, order=1, type=StageItemType.BRACKET_LOWER),
            ]
        elif not items:
            raise _Waiting(f"stage {stage.id} has no groups")
        plan = plan_seats(
            [
                SeatSource(
                    row.team_id,
                    row.team_id,
                    row.stage_item_id,
                    row.item_rank,
                    lower=isinstance(row.breakdown, dict) and row.breakdown.get("bracket") == "lower",
                )
                for row in outputs[edge.source_node_id, edge.source_port]
                if row.team_id is not None
            ],
            ranking=SeedRanking(stage.seed_ranking),
            target_items=items,
            double_elimination=stage.stage_type == StageType.DOUBLE_ELIMINATION,
            arrange_groups=stage.bracket_template is None,
            source_item_order=self.item_order,
            rng_seed=stage.id,
        )
        seats = {item_id: [seat.team_id for seat in seats] for item_id, seats in plan.items()}
        sizes = {scope: len(team_ids) for scope, team_ids in seats.items()}
        if self.sizes.setdefault(stage.id, sizes) != sizes:
            raise _Waiting(f"the results decide how many teams stage {stage.id} gets")
        return seats

    def _seeds_drawn(self, one: OddsStage, seats: Mapping[Scope, list[int]]) -> tuple[list[int], list[int]]:
        """The teams a drawn stage was seated with, and who holds the same seats after its move to ``ready``.

        That move swaps teams in place: a drawn stage cannot grow or shrink.
        """
        items = sorted(one.stage.items, key=lambda item: (item.order, item.id))
        if one.stage.stage_type in ELIMINATION_STAGE_TYPES:
            before = dict(zip((-1, -2), bracket_seeds(items, lower_bracket_item(one.stage, items)), strict=True))
        else:
            before = {item.id: collect_item_team_ids(item) for item in items}
        if any(len(before.get(scope, ())) != len(team_ids) for scope, team_ids in seats.items()):
            raise _Waiting(f"stage {one.stage.id} is drawn for another number of teams")
        return [t for scope in seats for t in before[scope]], [t for team_ids in seats.values() for t in team_ids]

    # Playing ------------------------------------------------------------------------------------------------

    def _series(self, home: int, away: int, best_of: int) -> tuple[int, int]:
        """The maps both sides win: until one has most of ``best_of`` or all are played."""
        p = self.odds[home] / (self.odds[home] + self.odds[away])
        won = lost = 0
        while 2 * max(won, lost) <= best_of and won + lost < best_of:
            if self.rng.random() < p:
                won += 1
            else:
                lost += 1
        return won, lost

    def _decided(self, pair: tuple[int, int], best_of: int) -> int:
        """The slot that wins a match somebody has to win: a draw advances nobody and is played again."""
        while True:
            won, lost = self._series(*pair, best_of)
            if won != lost:
                return int(lost > won)

    def _play_bracket(self, matches: tuple[_Match, ...], seeds: Sequence[int]) -> dict[int, int]:
        """The place of every team of the bracket."""
        places: dict[int, int] = {}
        results: list[tuple[int, int]] = []
        for m in matches:
            (a, x), (b, y) = m.origins
            pair = (
                results[a][x] if a >= 0 else x if a == _TEAM else seeds[x],
                results[b][y] if b >= 0 else y if b == _TEAM else seeds[y],
            )
            side = m.winner if m.winner is not None else self._decided(pair, m.best_of)
            if side == m.reset_slot:
                side = self._decided(pair, m.best_of)
            winner, loser = pair[side], pair[1 - side]
            results.append((winner, loser))
            if m.loser_place:
                places[loser] = m.loser_place
            if m.winner_place:
                places[winner] = m.winner_place
        given = sum((m.loser_place > 0) + (m.winner_place > 0) for m in matches)
        if len(places) != given or list(places.values()).count(1) != 1:
            raise _Broken("a bracket did not give every team one place and one team the title")
        return places

    def _bracket_table(self, one: OddsStage, seats: Mapping[Scope, list[int]] | None) -> tuple[_Table, bool]:
        """The stage's table, and whether every simulation gives the same one."""
        stage = one.stage
        seeds: list[int] = []
        drawn = any(encounter.seats for encounter in one.encounters)
        settled = one.closed or (
            bool(one.encounters) and all(e.completed and e.winner() is not None for e in one.encounters)
        )
        if settled:
            calculate = PLAYOFF_CALCULATORS[stage.stage_type]
            places = {row.team_id: row.ranking for row in calculate(sort_bracket_matches(one.encounters))}
        elif drawn:
            before = None
            if seats is not None:
                before, seeds = self._seeds_drawn(one, seats)
            if stage.id not in self.brackets:
                self.brackets[stage.id] = _drawn_bracket(one, before)
            places = self._play_bracket(self.brackets[stage.id], seeds)
        else:
            if seats is not None:
                upper, lower = seats[-1], seats[-2]
            else:
                items = sorted(stage.items, key=lambda item: (item.order, item.id))
                upper, lower = bracket_seeds(items, lower_bracket_item(stage, items))
            ranking = SeedRanking(stage.seed_ranking)
            upper, lower = (apply_seed_ranking(half, self.teams, ranking, rng_seed=stage.id) for half in (upper, lower))
            seeds = upper + lower
            size = (stage.id, len(upper), len(lower))
            if size not in self.brackets:
                self.brackets[size] = _planned_bracket(one, len(upper), len(lower))
            places = self._play_bracket(self.brackets[size], seeds)
        # A seeded team without a match (its match will not be played) is listed without a place.
        seeds = seeds or [team_id for item in stage.items for team_id in collect_item_team_ids(item)]
        ranked = sorted(places.items(), key=lambda row: (row[1] <= 0, row[1], row[0]))
        ranked += [(team_id, 0) for team_id in seeds if team_id not in places]
        table = apply_pins(ranked, one.pins.get(None, {}))
        rows = [(None, place, RankedStageTeam(team_id, matches=int(team_id in places))) for team_id, place, _ in table]
        return _Table(rows, {team_id for team_id, _, pinned in table if pinned}), settled

    def _scopes(self, one: OddsStage, seats: Mapping[Scope, list[int]] | None) -> list[_Scope]:
        stage = one.stage
        items = sorted(stage.items, key=lambda item: item.order) or [None]
        now: dict[int, int] = {}
        if seats is not None and any(encounter.seats for encounter in one.encounters):
            now = dict(zip(*self._seeds_drawn(one, seats), strict=True))
        scopes = []
        for item in items:
            scope = item.id if item is not None else None
            team_ids = seats[scope] if seats is not None else collect_item_team_ids(item) if item is not None else []
            if seats is not None:
                item = SimpleNamespace(inputs=[SimpleNamespace(slot=i, team_id=t) for i, t in enumerate(team_ids)])
            mine = [e for e in sort_bracket_matches(one.encounters) if item is None or e.stage_item_id == scope]
            opened = [] if one.closed else [e for e in mine if not e.completed]
            if any(len(encounter.seats) != 2 for encounter in opened):
                raise _Waiting(f"a match of stage {stage.id} has an empty seat")
            scopes.append(
                _Scope(
                    scope,
                    item,
                    team_ids,
                    mine if one.closed else [e for e in mine if e.completed],
                    [(e.round, *(now.get(s.team_id, s.team_id) for s in e.seats), one.best_of[e.id]) for e in opened],
                    [(now.get(team_id, team_id), number) for team_id, number in one.byes.get(scope, ())],
                )
            )
        return scopes

    def _pairs_on(self, one: OddsStage, group: _Scope) -> bool:
        """Whether rounds of the group are still to be paired."""
        if one.closed:
            return False
        last = max((e.round for e in group.played), default=0)
        last = max([last, *(round_number for round_number, *_ in group.drawn)])
        if one.stage.stage_type == StageType.ROUND_ROBIN:
            return last == 0
        return last < stage_max_rounds(one.stage)

    def _play_group(self, one: OddsStage, group: _Scope) -> tuple[list[RankedStageTeam], set[int]]:
        stage = one.stage
        played, byes = list(group.played), list(group.byes)

        def play(round_number: int, home: int, away: int, best_of: int) -> None:
            won, lost = self._series(home, away, best_of)
            seats = (Seat(home, 1, won, 1 if won >= lost else 2), Seat(away, 2, lost, 1 if lost >= won else 2))
            played.append(StageEncounter(-len(played) - 1, round_number, stage.id, group.id, True, seats))

        for match in group.drawn:
            play(*match)
        if self._pairs_on(one, group):
            if len(group.team_ids) < 2:
                raise _Waiting(f"group {group.id} of stage {stage.id} has no teams")
            lengths = best_of_config(stage)
            while (number := max((e.round for e in played), default=0) + 1) <= (
                1 if stage.stage_type == StageType.ROUND_ROBIN else stage_max_rounds(stage)
            ):
                try:
                    skeleton = self._next_round(stage, group, played, byes, number)
                except SwissPairingImpossibleError:
                    break
                if not skeleton.pairings:
                    break
                if skeleton.bye_team_id is not None:
                    byes.append((skeleton.bye_team_id, number))
                for p in skeleton.pairings:
                    best_of = p.best_of or resolve_best_of(lengths, p.round_number, is_final=False)
                    play(p.round_number, p.team_ids[0], p.team_ids[1], best_of)
        table = rank_group(stage, group.item, played, byes=byes)
        return _pin_group_table(table, one.pins.get(group.id, {}), tiebreak_order=_tiebreak_order(stage))

    def _next_round(
        self,
        stage: Any,
        group: _Scope,
        played: Sequence[StageEncounter],
        byes: Sequence[tuple[int, int | None]],
        number: int,
    ) -> BracketSkeleton:
        # Pairing may search for most of a second.
        self.check_time()
        if stage.stage_type == StageType.ROUND_ROBIN:
            return generate_bracket(StageType.ROUND_ROBIN, group.team_ids)
        table = None
        if played:
            table = [
                SwissStanding(row.team_id, row.points, row.median_buchholz, row.wins + row.byes, row.loses)
                for row in rank_group(stage, group.item, played, byes=byes, for_pairing=True)
            ]
        return swiss_round(
            stage,
            group.team_ids,
            table,
            played_pairs={frozenset(seat.team_id for seat in e.seats) for e in played},
            bye_history={team_id for team_id, _ in byes},
            round_number=number,
        )

    def _group_table(self, one: OddsStage, seats: Mapping[Scope, list[int]] | None) -> tuple[_Table, bool]:
        """The stage's table, and whether every simulation gives the same one."""
        rows: list[tuple[Scope, int, RankedStageTeam]] = []
        pinned: set[int] = set()
        settled = True
        for group in self._scopes(one, seats):
            settled = settled and not group.drawn and not self._pairs_on(one, group)
            table, by_hand = self._play_group(one, group)
            rows += [(group.id, place, team) for place, team in enumerate(table, 1)]
            pinned |= by_hand
        return _Table(rows, pinned, tied=not settled or one.stage.id in self.deciding), settled

    def _toss(self, table: _Table) -> _Table:
        """An order by lot inside every tie the metrics could not break: a cut through it goes by that, as the organizer
        has yet to decide. The tie itself stays."""
        rows: list[tuple[Scope, int, RankedStageTeam]] = []
        # An untied team stands alone: no two rows of a scope share a place.
        for _, run in groupby(table.rows, key=lambda row: (row[0], row[2].tie_group or -row[1])):
            tied = list(run)
            teams = [team for *_, team in tied]
            self.rng.shuffle(teams)
            rows += [(scope, place, team) for (scope, place, _), team in zip(tied, teams, strict=True)]
        return _Table(rows, table.pinned, tied=True)

    def _table(self, one: OddsStage, seats: Mapping[Scope, list[int]] | None) -> _Table:
        table = self.settled.get(one.stage.id)
        if table is None:
            build = self._group_table if one.stage.stage_type in GROUP_STAGE_TYPES else self._bracket_table
            table, settled = build(one, seats)
            if settled:
                self.settled[one.stage.id] = table
        return self._toss(table) if table.tied else table

    # Flow ---------------------------------------------------------------------------------------------------

    def _stage_rows(self, one: OddsStage, table: _Table) -> list[ResultRow]:
        """The table on the stage's ``ranking`` port, ordered as the flow engine reads it from ``standing``."""
        stage = one.stage
        thresholds = SwissThresholds.of(stage) if stage.stage_type == StageType.SWISS else None
        # Equal places of a bracket are shared, but a cut goes through them all the same.
        toss = stage.id in self.deciding
        rows = [
            (
                (
                    place <= 0,
                    place,
                    self.item_order.get(scope, -1),
                    -team.points,
                    self.rng.random() if toss else team.team_id,
                ),
                ResultRow(
                    None,
                    team.team_id,
                    scope,
                    place,
                    team.points,
                    team.tie_group,
                    {"swiss_status": status}
                    if thresholds and (status := thresholds.status(team.wins + team.byes, team.loses))
                    else None,
                ),
            )
            for scope, place, team in table.rows
        ]
        rows.sort(key=lambda row: row[0])
        return _share_places(compute_merge([[row for _, row in rows]]))

    def _outputs(self, node_id: int, outputs: dict[tuple[int, str], list[ResultRow]]) -> None:
        """Compute ``node_id``'s ports into ``outputs``; stages before it have written theirs."""
        node = self.nodes[node_id]
        if any(key[0] == node_id for key in outputs):
            return
        if node.kind == FlowNodeKind.FORMATION:
            teams = self.plan.formations.get(node_id, ())
            outputs[node_id, "teams"] = [ResultRow(None, team_id) for team_id in teams]
            return
        if node.kind in (FlowNodeKind.STAGE, FlowNodeKind.REGISTRATION):
            raise _Waiting(f"node {node_id} has no teams yet")
        for edge in self.incoming[node_id]:
            self._outputs(edge.source_node_id, outputs)
        inputs = [outputs[edge.source_node_id, edge.source_port] for edge in self.incoming[node_id]]
        if not inputs or not all(inputs):
            raise _Waiting(f"node {node_id} has an input without teams")
        config: Any = self.configs.get(node_id)
        self._assert_chosen(node_id)
        if node.kind == FlowNodeKind.FILTER:
            ports = compute_filter(config, inputs[0], item_order=self.item_order).ports
        elif node.kind == FlowNodeKind.SPLIT:
            ports = compute_split(config, inputs[0]).ports
        elif node.kind == FlowNodeKind.LEADERBOARD:
            ports = compute_leaderboard(config, inputs[0]).ports
        else:
            ports = {"merged": compute_merge(inputs)}
        outputs |= {(node_id, port): rows for port, rows in ports.items()}
        if node.kind in (FlowNodeKind.FILTER, FlowNodeKind.SPLIT):
            self._cut_ties(node_id, inputs[0], ports)

    def _cut_ties(self, node_id: int, rows: Sequence[ResultRow], ports: Mapping[str, Sequence[ResultRow]]) -> None:
        """Note the tie groups this node sends to different ports, or through only in part."""
        tied: defaultdict[int, list[int]] = defaultdict(list)
        for row in rows:
            if row.tie_group is not None and row.team_id is not None:
                tied[row.tie_group].append(row.team_id)
        if not tied:
            return
        port_of = {row.team_id: port for port, passed in ports.items() for row in passed}
        for team_ids in tied.values():
            if len({port_of.get(team_id) for team_id in team_ids}) > 1:
                for team_id in team_ids:
                    self.cuts[team_id] += ((node_id, port_of.get(team_id)),)

    def play(self, strengths: Iterable[float], rng: random.Random) -> list[int]:
        """One finish of the tournament: the final place of every team."""
        self.check_time()
        self.rng = rng
        self.cuts.clear()
        self.odds = dict(zip(self.team_ids, strengths, strict=True))
        outputs: dict[tuple[int, str], list[ResultRow]] = {}
        tables: list[tuple[OddsStage, _Table]] = []
        for one in self.stages:
            seats = None
            if one.stage.id in self.waits:
                edge = self.incoming[self.node_of[one.stage.id]][0]
                self._outputs(edge.source_node_id, outputs)
                seats = self._seats(one, outputs)
            table = self._table(one, seats)
            tables.append((one, table))
            if self.waits or self.sink is not None:
                node_id = self.node_of.get(one.stage.id)
                if node_id is not None:
                    outputs[node_id, "ranking"] = self._stage_rows(one, table)
        if self.sink is not None:
            self._outputs(self.sink, outputs)
            places = _board_places(outputs[self.sink, "ranking"], self.cuts)
        else:
            places = _overall_places(tables)
        if not places:
            raise _Waiting("nobody has a place")
        self._assert_champions(tables)
        if 1 not in places.values():
            raise _Broken("nobody has the first place")
        # A team nothing places never played: behind everybody who did.
        last = sum(place > 0 for place in places.values()) + 1
        return [places.get(team_id) or last for team_id in self.team_ids]

    def _assert_champions(self, tables: Sequence[tuple[OddsStage, _Table]]) -> None:
        """Every playoff somebody played has one champion, or was ended before its final and sends the rest to a later
        stage. One ended before its first round decides nothing."""
        later: set[int] = set()
        for one, table in sorted(tables, key=lambda pair: (pair[0].stage.order, pair[0].stage.id), reverse=True):
            if one.stage.stage_type in ELIMINATION_STAGE_TYPES and any(team.matches for *_, team in table.rows):
                champions = sum(place == 1 for _, place, _ in table.rows)
                plays_on = any(place <= 0 and team.team_id in later for _, place, team in table.rows)
                if champions > 1 or (not champions and not plays_on):
                    raise _Broken(f"stage {one.stage.id} has {champions} champions")
            later.update(team.team_id for *_, team in table.rows)


def _sink(plan: OddsPlan) -> int | None:
    """The leaderboard that names the final places: one nothing follows, the latest."""
    leads = {edge.source_node_id for edge in plan.edges}
    boards = [node.id for node in plan.nodes if node.kind == FlowNodeKind.LEADERBOARD and node.id not in leads]
    return max(boards, default=None)


def _board_places(rows: Sequence[ResultRow], cuts: Mapping[int, tuple[Any, ...]]) -> dict[int, int]:
    """A leaderboard's places, a tie group at its first one (``shared.services.participant_result``, rule 1).

    A cut through a tie group left two: the organizer who breaks the tie there breaks it here too.
    """
    heads: dict[tuple[Any, ...], int] = {}
    return {
        row.team_id: rank if row.tie_group is None else heads.setdefault((row.tie_group, cuts.get(row.team_id)), rank)
        for rank, row in enumerate(rows, 1)
        if row.team_id is not None
    }


def _overall_places(tables: Sequence[tuple[OddsStage, _Table]]) -> dict[int, int]:
    """The final places without a leaderboard: what ``calculate_overall_positions`` of tournament-service gives.

    A playoff's places stand as they are. Everybody else follows by stage, place in the group and points, a stage row
    at a time, and a team's place is the one of its last stage.
    """
    ordered = sorted(tables, key=lambda pair: (pair[0].stage.order, pair[0].stage.id))
    rows = [
        (one, place, team)
        for one, table in ordered
        for _, place, team in table.rows
        if team.matches > 0 or team.team_id in table.pinned
    ]
    playoff: dict[int, int] = {}
    for one, place, team in rows:
        if one.stage.stage_type in ELIMINATION_STAGE_TYPES:
            playoff[team.team_id] = place or playoff.get(team.team_id, 0)
    rest = [row for row in rows if row[2].team_id not in playoff]
    if not playoff:
        # Only its last stage counts for a team that played several.
        rest = list({row[2].team_id: row for row in rest}.values())
    rest.sort(
        key=lambda row: (row[0].stage.order, -row[1], row[2].points, row[2].head_to_head, row[2].median_buchholz),
        reverse=True,
    )
    places: dict[int, int] = dict(playoff)
    last_stage: dict[int, tuple[int, int]] = {}
    for place, (one, _, team) in enumerate(rest, len(playoff) + 1):
        stage = (one.stage.order, one.stage.id)
        if stage > last_stage.get(team.team_id, (-1, -1)):
            last_stage[team.team_id], places[team.team_id] = stage, place
    return places


def refusal(plan: OddsPlan, *, deadline: float = math.inf) -> str | None:
    """Why the plan has no honest odds: ``unsupported`` never will, ``waiting`` does not know the teams of a stage yet,
    ``failed`` found no answer before ``deadline`` (``time.monotonic``)."""
    if any(
        not one.duels
        or one.stage.stage_type == StageType.FFA_LEAGUE
        or (one.stage.stage_type == StageType.INDIVIDUAL_SWISS and not one.closed)
        for one in plan.stages
    ) or any(node.kind == FlowNodeKind.AGGREGATE for node in plan.nodes):
        return "unsupported"
    sink = _sink(plan)
    if sink is not None and resolve_units(plan.nodes, plan.edges)[sink] != FlowUnit.TEAMS:
        return "unsupported"
    if all(one.stage.stage_type == StageType.INDIVIDUAL_SWISS for one in plan.stages):
        return "unsupported"
    try:
        # One finish between equal teams walks every step a simulation takes.
        _Game(plan, deadline).play([1.0] * len(plan.teams), random.Random(0))
    except NoOdds as refused:
        if refused.status == "failed":
            logger.error("Tournament %s has no odds: %s", plan.stages[0].stage.tournament_id, refused)
        return refused.status
    except ValueError:
        return "waiting"
    return None


def simulate(
    plan: OddsPlan, mean: np.ndarray, cov: np.ndarray, *, sims: int = 1000, seed: int, deadline: float = math.inf
) -> np.ndarray:
    """Final places, sims x teams. At ``deadline`` (``time.monotonic``) it stops with what it has.

    Raises :class:`NoOdds` when that is less than :data:`MIN_SIMS`, and when the results of a simulation leave open who
    plays on. Every simulation draws its own strengths, so a team that keeps winning is also stronger later in the same
    run. The same plan, strengths and seed give the same places; a run cut short gives the first of them.
    """
    game = _Game(plan, deadline)
    rng = random.Random(seed)
    noise = np.random.default_rng(seed).standard_normal((sims, len(mean)))
    strengths = mean + noise @ np.linalg.cholesky(cov).T
    odds = np.exp(strengths - strengths.max(axis=1, keepdims=True))
    places = np.empty((sims, len(mean)), dtype=np.int16)
    for i in range(sims):
        try:
            places[i] = game.play(odds[i].tolist(), rng)
        except _OutOfTime:
            if i < min(sims, MIN_SIMS):
                raise _OutOfTime(f"only {i} simulations before the deadline") from None
            return places[:i]
    return places


def summarize(places: np.ndarray, team_ids: Sequence[int]) -> list[dict[str, Any]]:
    """Per team: the title chance, the 10th to 90th percentile place and, once every simulation agrees, the place."""
    low, high = np.percentile(places, (10, 90), axis=0, method="inverted_cdf")
    certain = (places == places[0]).all(axis=0)
    title = (places == 1).mean(axis=0)
    return [
        {
            "team_id": team_id,
            "title": float(title[i]),
            "place_low": int(low[i]),
            "place_high": int(high[i]),
            "place": int(places[0, i]) if certain[i] else None,
        }
        for i, team_id in enumerate(team_ids)
    ]
