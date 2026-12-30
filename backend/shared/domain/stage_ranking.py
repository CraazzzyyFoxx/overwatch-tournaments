"""How a stage ranks its teams: pure, over the encounters ``shared.services.stage_encounters`` loads."""

import typing
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field

from shared.core import enums
from shared.core.enums import StageType
from shared.domain.encounter_scoring import STANDING_DIGITS, ScoringRules
from shared.domain.ffa_formula import round_half_up
from shared.domain.stage.pins import apply_pins
from shared.domain.tournament_utils import (
    completed_encounters_in_finished_rounds as _shared_completed_encounters_in_finished_rounds,
)
from shared.domain.tournament_utils import is_completed_encounter

GROUP_STAGE_TYPES = {StageType.ROUND_ROBIN, StageType.SWISS}
ELIMINATION_STAGE_TYPES = {
    StageType.SINGLE_ELIMINATION,
    StageType.DOUBLE_ELIMINATION,
}
FFA_STAGE_TYPES = {StageType.FFA_LEAGUE}

RULE_PRESET_DEFAULTS: dict[str, list[str]] = {
    "challonge_round_robin": [
        "points",
        "head_to_head",
        "median_buchholz",
        "match_wins",
        "score_differential",
    ],
    "challonge_swiss": [
        "points",
        "median_buchholz",
        "buchholz",
        "match_wins",
        "score_differential",
    ],
    "bracket_default": [
        "points",
        "head_to_head",
        "median_buchholz",
        "score_differential",
        "match_wins",
    ],
    # The stage's own headline column is spliced in by ``_tiebreak_order``: it
    # is not a fixed metric name, it depends on what the organizer configured.
    "ffa_default": [
        "points",
        "ffa_game_wins",
        "ffa_last_placement",
    ],
}

#: A tiebreak by the sum of one stage column: ``ffa_stat:kills``. The key after
#: the prefix is an organizer's column key, so it is validated against the
#: stage, not against a fixed list.
FFA_STAT_PREFIX = "ffa_stat:"


#: Every metric ``_metric_value`` can actually score. A stage's configured order
#: is filtered against this: an unknown string would silently rank every team
#: equal (``return 0``), which reads as "the tiebreaker did nothing" instead of
#: "the tiebreaker does not exist".
KNOWN_TIEBREAK_METRICS = frozenset(
    {
        "points",
        "match_wins",
        "head_to_head",
        "buchholz",
        "median_buchholz",
        "progressive_score",
        "score_differential",
        "map_differential",
        "wins_as_higher_stage_specific_metric",
        "ffa_game_wins",
        "ffa_best_placement",
        "ffa_last_placement",
    }
)


@dataclass
class RankedStageTeam:
    team_id: int
    matches: int = 0
    wins: int = 0
    draws: int = 0
    loses: int = 0
    points: float = 0.0
    opponents: list[int] = field(default_factory=list)
    buchholz: float = 0.0
    median_buchholz: float = 0.0
    head_to_head: int = 0
    score_differential: int = 0
    #: FFA only: every stage column summed, already oriented so that more is
    #: better, plus the placement metrics below.
    ffa_stats: dict[str, float] = field(default_factory=dict)
    ffa_best_placement: int | None = None
    ffa_last_placement: int | None = None
    #: Position of the head of this team's tie cluster, ``None`` when it is not
    #: tied. Teams sharing a value were equal on every configured metric; their
    #: relative order is the team-id fallback, not earned. A pinned team is never
    #: in a cluster: its place was decided, not tied.
    tie_group: int | None = None
    byes: int = 0
    progressive_rounds: dict[str, float] | None = None
    progressive_score: float = 0.0


@dataclass(frozen=True, slots=True)
class Seat:
    """One participation as the stage table reads it."""

    team_id: int
    slot: int
    score: float
    placement: int | None


@dataclass(frozen=True, slots=True)
class StageEncounter:
    """One encounter of a stage, flattened for the ranking engine.

    The bracket position lives in ``tournament.bracket_encounter`` and the
    result on the participations, not on the ``tournament.encounter`` row.
    Assembled once by :func:`shared.services.stage_encounters.load_stage_encounters` so the
    ranking below stays a pure function of plain data, which the Swiss pairing
    preview and the tests also build by hand.
    """

    id: int
    round: int
    stage_id: int | None
    stage_item_id: int | None
    completed: bool
    #: The LIVE seats, in slot order.
    seats: tuple[Seat, ...]
    #: An upper-round encounter every link into which carries a LOSING place
    #: (``encounter_link.source_position > 1``): a third-place match. It decides
    #: 3rd and 4th, so it is never the final however high its round.
    third_place: bool = False

    @property
    def is_duel(self) -> bool:
        """Two seats: the only shape ``score_differential`` and head-to-head
        are defined for. A wider encounter is not given an invented home side
        so the metric can be computed anyway."""
        return len(self.seats) == 2

    def places(self) -> dict[int, int]:
        """Each seat's place, best first, equal results sharing a place.

        ``encounter.team.placement`` is what the single result writer decided,
        so it is the answer whenever it is there. A completed encounter without
        one -- a Challonge import of a row nobody re-scored -- falls back to
        competition ranking by score, which is the same rule the engine's own
        ``_rank`` applies.
        """
        if self.seats and all(seat.placement is not None for seat in self.seats):
            return {seat.team_id: typing.cast(int, seat.placement) for seat in self.seats}
        places: dict[int, int] = {}
        place, previous = 0, None
        for index, seat in enumerate(sorted(self.seats, key=lambda one: (-one.score, one.slot)), 1):
            if seat.score != previous:
                place, previous = index, seat.score
            places[seat.team_id] = place
        return places

    def winner(self) -> int | None:
        """The team that finished alone in first, or ``None`` for a draw."""
        firsts = [team_id for team_id, place in self.places().items() if place == 1]
        return firsts[0] if len(firsts) == 1 else None

    @property
    def status(self) -> enums.EncounterStatus:
        """What ``shared.domain.tournament_utils`` asks of an encounter.

        Those helpers are the ONE definition of "counts toward standings" and
        of "is this round closed"; they read ``.status`` and ``.id``, so the
        flattened row answers both rather than forking the predicate here.
        """
        return enums.EncounterStatus.COMPLETED if self.completed else enums.EncounterStatus.OPEN


def _rounds(encounters: typing.Sequence[StageEncounter]) -> dict[int, int]:
    """The playable set keyed by id, as ``shared.domain.tournament_utils`` wants
    it: an encounter with an empty seat is not playable and is left out."""
    return {
        encounter.id: encounter.round
        for encounter in encounters
        if all(seat.team_id is not None for seat in encounter.seats) and encounter.seats
    }


def _completed_encounters_in_finished_rounds(
    encounters: typing.Sequence[StageEncounter],
) -> list[StageEncounter]:
    """Ignore partially completed rounds; a bronze result closes on its own."""
    regular = [encounter for encounter in encounters if not encounter.third_place]
    return [
        *_shared_completed_encounters_in_finished_rounds(regular, _rounds(regular)),
        *(encounter for encounter in encounters if encounter.third_place and is_completed_encounter(encounter)),
    ]


def _assign_final_round_placements(
    encounters: typing.Sequence[StageEncounter],
    data: dict[int, dict[str, int]],
) -> None:
    """Hand out 1st/2nd from the bracket's structural final, 3rd/4th from a third-place match.

    The final is the highest positive round that *exists*, not the highest one
    already played: the latter hands out two firsts and two seconds the moment
    both semi-finals are done while the final is still open. Placements are
    assigned only once every encounter of that round is completed. For double
    elimination the lazily created Grand Final Reset lands in GF+1 and so
    becomes the final as soon as it exists. A third-place match is left out of
    that round -- it may share it -- and places its own seats once completed.
    """
    positive = [encounter for encounter in encounters if encounter.round > 0 and not encounter.third_place]
    if positive:
        final_round = max(encounter.round for encounter in positive)
        final_matches = [encounter for encounter in positive if encounter.round == final_round]
        if all(is_completed_encounter(encounter) for encounter in final_matches):
            _place_match(final_matches, data, best=1)
    _place_match(
        [encounter for encounter in encounters if encounter.third_place and is_completed_encounter(encounter)],
        data,
        best=3,
    )


def _place_match(
    matches: typing.Sequence[StageEncounter],
    data: dict[int, dict[str, int]],
    *,
    best: int,
) -> None:
    """The winner of each match takes ``best``, everyone else ``best + 1``; a drawn match places no one."""
    for match in matches:
        winner = match.winner()
        if winner is None:
            continue
        data[winner]["placement"] = best
        for seat in match.seats:
            if seat.team_id != winner:
                data[seat.team_id]["placement"] = best + 1


def _rule_profile(stage: typing.Any) -> str:
    if stage.ranking_preset:
        return stage.ranking_preset
    if stage.stage_type == StageType.FFA_LEAGUE:
        return "ffa_default"
    if stage.stage_type == StageType.SWISS:
        return "challonge_swiss"
    if stage.stage_type == StageType.ROUND_ROBIN:
        return "challonge_round_robin"
    return "bracket_default"


def normalize_tiebreak_order(
    metrics: typing.Iterable[typing.Any], *, ffa_columns: typing.Sequence[str] = ()
) -> list[str]:
    """The order the engine will actually apply, from whatever was configured.

    The stored order's own sequence is honoured verbatim, including where it
    puts ``points``: every preset already leads with it, and hoisting it would
    override an explicit organizer choice. What this does fix are the two things
    a stored list can say that mean nothing:

    - unknown metrics are dropped: ``_metric_value`` scores them 0 for every
      team, which is indistinguishable from a tiebreaker that never fires;
    - duplicates collapse to their first occurrence -- a second pass over one
      metric can never separate teams the first pass left equal.

    ``ffa_stat:<key>`` is known only while the stage still has that column:
    deleting a column must not leave a tiebreaker that scores every team 0.

    An organizer's fixed place is not a metric: it is a ``StandingPin``, applied
    after this order has ranked the table (:func:`apply_pins`).
    """
    columns = {f"{FFA_STAT_PREFIX}{key}" for key in ffa_columns}
    ordered: list[str] = []
    for metric in metrics:
        if not isinstance(metric, str) or (metric not in KNOWN_TIEBREAK_METRICS and metric not in columns):
            continue
        if metric not in ordered:
            ordered.append(metric)
    return ordered


def _tiebreak_order(stage: typing.Any, *, rules: ScoringRules | None = None, for_pairing: bool = False) -> list[str]:
    """``rules`` is passed by the FFA builder, which already compiled them.

    Without them only the column keys are read off the rule row: the standings read asks this too, and compiling
    both formulas there just to list the keys was wasted work.
    """
    if rules is not None:
        columns = rules.column_keys
    elif stage.stage_type == StageType.FFA_LEAGUE:
        columns = tuple(str(column["key"]) for column in stage.scoring_rule.columns or ())
    else:
        columns = ()
    if stage.tiebreak_order is not None:
        normalized = normalize_tiebreak_order(stage.tiebreak_order, ffa_columns=columns)
        # Monrad's stable sort inherits this order for equal points and Buchholz, including who gets a bye.
        if (for_pairing or stage.stage_type != StageType.SWISS) and "progressive_score" in normalized:
            normalized.remove("progressive_score")
        # A stored list with nothing the engine knows would rank by team id alone.
        if normalized:
            return normalized
    profile = _rule_profile(stage)
    preset = RULE_PRESET_DEFAULTS.get(profile, RULE_PRESET_DEFAULTS["bracket_default"])
    if profile == "ffa_default" and columns:
        # The stage's first column is its headline stat: "most kills wins the
        # tie" is what an organizer means by an unconfigured FFA league.
        preset = [*preset[:2], f"{FFA_STAT_PREFIX}{columns[0]}", *preset[2:]]
    return normalize_tiebreak_order(preset, ffa_columns=columns)


#: Points per win/draw/loss where the stage sets none.
DEFAULT_WIN_POINTS, DEFAULT_DRAW_POINTS, DEFAULT_LOSS_POINTS = 1.0, 0.5, 0.0


def _scoring(stage: typing.Any) -> tuple[float, float, float]:
    """Points per win/draw/loss: the stage's own where it set one, else the defaults."""
    return (
        DEFAULT_WIN_POINTS if stage.win_points is None else stage.win_points,
        DEFAULT_DRAW_POINTS if stage.draw_points is None else stage.draw_points,
        DEFAULT_LOSS_POINTS if stage.loss_points is None else stage.loss_points,
    )


#: Stands in for "this team has no placement yet" so the negated placement
#: metrics sort it below every real place instead of above first place.
_NO_PLACEMENT = 10**9


def _metric_value(team: RankedStageTeam, metric: str) -> float | int:
    if metric == "points":
        return team.points
    if metric == "match_wins":
        return team.wins
    if metric == "head_to_head":
        return team.head_to_head
    # Buchholz beyond STANDING_DIGITS is noise (custom scoring / bye points): rounded,
    # near-equal opposition falls through to the next tiebreaker instead.
    if metric == "buchholz":
        return round_half_up(team.buchholz, STANDING_DIGITS)
    if metric == "median_buchholz":
        return round_half_up(team.median_buchholz, STANDING_DIGITS)
    if metric == "progressive_score":
        return team.progressive_score
    if metric in {"score_differential", "map_differential"}:
        return team.score_differential
    if metric == "wins_as_higher_stage_specific_metric":
        return team.wins
    if metric == "ffa_game_wins":
        return team.wins
    if metric.startswith(FFA_STAT_PREFIX):
        # Already oriented by ``_ranking_stats``; a team with no value for the
        # column reads as 0, which is what "has not played" sums to anyway.
        return team.ffa_stats.get(metric[len(FFA_STAT_PREFIX) :], 0.0)
    # Lower place is better and the sort is descending: negate, with "never
    # played" ranking below every real place.
    if metric == "ffa_best_placement":
        return -(team.ffa_best_placement or _NO_PLACEMENT)
    if metric == "ffa_last_placement":
        return -(team.ffa_last_placement or _NO_PLACEMENT)
    return 0


def _sort_ranked_teams(
    teams: list[RankedStageTeam],
    *,
    tiebreak_order: list[str],
) -> list[RankedStageTeam]:
    ordered = list(teams)
    # Lowest-priority key first: the metric loop below is applied in reverse, so
    # this decides only teams every configured metric left equal. Without it the
    # order of two identical teams is whatever order they were first seen in
    # (encounter iteration), which is not stable across recalculations -- and
    # ``position`` feeds playoff seeding, so an unstable pair silently moves a
    # team between the upper and lower bracket.
    ordered.sort(key=lambda team: team.team_id)
    for metric in reversed(tiebreak_order):
        ordered.sort(key=lambda team: _metric_value(team, metric), reverse=True)
    return ordered


def assign_tie_groups(
    ordered: typing.Sequence[RankedStageTeam],
    *,
    tiebreak_order: typing.Sequence[str],
    pinned: typing.Collection[int] = (),
) -> None:
    """Mark runs of adjacent teams no configured metric could separate.

    ``ordered`` is the final table order, so a run's head is its first place. A
    team in ``pinned`` is never part of a run -- its place was set by hand, which
    is exactly what resolves a tie -- and it splits the teams around it.
    """

    def key(team: RankedStageTeam) -> tuple:
        if team.team_id in pinned:
            return ("pinned", team.team_id)
        return tuple(_metric_value(team, metric) for metric in tiebreak_order)

    for team in ordered:
        team.tie_group = None
    start = 0
    for index in range(1, len(ordered) + 1):
        if index < len(ordered) and key(ordered[index]) == key(ordered[start]):
            continue
        if index - start > 1:
            head_position = start + 1
            for team in ordered[start:index]:
                team.tie_group = head_position
        start = index


def _pin_group_table(
    ordered: list[RankedStageTeam],
    pins: typing.Mapping[int, int],
    *,
    tiebreak_order: list[str],
) -> tuple[list[RankedStageTeam], set[int]]:
    """A ranked group table with its pins applied and its ties re-marked."""
    by_id = {team.team_id: team for team in ordered}
    placed = apply_pins([(team.team_id, index) for index, team in enumerate(ordered, 1)], pins)
    final = [by_id[team_id] for team_id, _position, _pinned in placed]
    pinned = {team_id for team_id, _position, is_pinned in placed if is_pinned}
    assign_tie_groups(final, tiebreak_order=tiebreak_order, pinned=pinned)
    return final, pinned


def _calculate_buchholz(
    teams_by_id: dict[int, RankedStageTeam],
) -> None:
    for team in teams_by_id.values():
        opponent_scores = [
            teams_by_id[opponent_id].points for opponent_id in team.opponents if opponent_id in teams_by_id
        ]
        team.buchholz = float(sum(opponent_scores))
        if len(opponent_scores) > 2:
            trimmed = sorted(opponent_scores)[1:-1]
            team.median_buchholz = float(sum(trimmed))
        else:
            team.median_buchholz = float(sum(opponent_scores))


def _calculate_head_to_head(
    teams_by_id: dict[int, RankedStageTeam],
    encounters: typing.Sequence[StageEncounter],
) -> None:
    """Wins between teams level on points. Two-seat encounters only: "who beat
    whom" has no meaning for a lobby where three teams met at once."""
    points_buckets: dict[float, set[int]] = defaultdict(set)
    for team in teams_by_id.values():
        points_buckets[team.points].add(team.team_id)

    for team_ids in points_buckets.values():
        if len(team_ids) < 2:
            continue
        for encounter in encounters:
            if not encounter.is_duel or not team_ids.issuperset(seat.team_id for seat in encounter.seats):
                continue
            winner = encounter.winner()
            if winner is not None:
                teams_by_id[winner].head_to_head += 1


def progressive_score(rounds: typing.Mapping[str, float]) -> float:
    return round_half_up(sum(rounds.values()), STANDING_DIGITS)


def _calculate_progress(
    teams: dict[int, RankedStageTeam],
    gains: dict[int, dict[int, float]],
    byes: typing.Sequence[tuple[int, int | None]],
    bye_points: float,
) -> None:
    closed = sorted(gains)
    for team_id, bye_round in byes:
        # Undated byes predate round tracking and count from the start, as in Swiss stakes.
        if bye_round is None:
            if not closed:
                continue
            bye_round = closed[0]
        if bye_round in gains:
            scores = gains[bye_round]
            scores[team_id] = scores.get(team_id, 0.0) + bye_points
    for team in teams.values():
        running = 0.0
        rounds: dict[str, float] = {}
        for number in closed:
            running += gains[number].get(team.team_id, 0.0)
            rounds[str(number)] = round_half_up(running, STANDING_DIGITS)
        team.progressive_rounds = rounds
        team.progressive_score = progressive_score(rounds)


def prepare_teams_for_groups(
    encounters: typing.Sequence[StageEncounter],
    *,
    seed_team_ids: typing.Sequence[int] | None = None,
    byes: typing.Sequence[tuple[int, int | None]] = (),
    bye_points: float = 1.0,
    win_points: float = 1.0,
    draw_points: float = 0.5,
    loss_points: float = 0.0,
    tiebreak_order: list[str] | None = None,
) -> list[RankedStageTeam]:
    """Rank one group's teams from the encounters they played.

    A result is a PLACE inside the encounter: the team alone in first won, teams
    sharing first drew, everyone else lost -- for a duel and for a group whose
    encounters seat more than two alike. ``score_differential`` is a difference
    between TWO numbers and is therefore only summed for two-seat encounters.
    """
    completed_encounters = _completed_encounters_in_finished_rounds(encounters)
    order = normalize_tiebreak_order(tiebreak_order or RULE_PRESET_DEFAULTS["bracket_default"])
    gains: defaultdict[int, dict[int, float]] | None = defaultdict(dict) if "progressive_score" in order else None
    team_cache: dict[int, RankedStageTeam] = {}

    for team_id in seed_team_ids or []:
        team_cache.setdefault(team_id, RankedStageTeam(team_id=team_id))

    for encounter in completed_encounters:
        seats = encounter.seats
        places = encounter.places()
        drawn = sum(1 for place in places.values() if place == 1) > 1
        for seat in seats:
            team = team_cache.get(seat.team_id)
            if team is None:
                team = team_cache[seat.team_id] = RankedStageTeam(team_id=seat.team_id)
            team.matches += 1
            team.opponents.extend(other.team_id for other in seats if other is not seat)
            if encounter.is_duel:
                opponent = next(other for other in seats if other is not seat)
                team.score_differential += int(seat.score) - int(opponent.score)
            if places[seat.team_id] != 1:
                team.loses += 1
                points = loss_points
            elif drawn:
                team.draws += 1
                points = draw_points
            else:
                team.wins += 1
                points = win_points
            team.points += points
            if gains is not None:
                scores = gains[encounter.round]
                scores[team.team_id] = scores.get(team.team_id, 0.0) + points

    for team_id, _ in byes:
        team = team_cache.get(team_id)
        if team is None:
            team = team_cache[team_id] = RankedStageTeam(team_id=team_id)
        team.byes += 1
        team.points += bye_points

    if gains is not None:
        _calculate_progress(team_cache, gains, byes, bye_points)
    _calculate_buchholz(team_cache)
    _calculate_head_to_head(team_cache, completed_encounters)
    ordered = _sort_ranked_teams(list(team_cache.values()), tiebreak_order=order)
    assign_tie_groups(ordered, tiebreak_order=order)
    return ordered


def _participants(encounters: typing.Sequence[StageEncounter]) -> list[int]:
    """Every team that played one of these encounters, in first-seen order."""
    return list(dict.fromkeys(seat.team_id for encounter in encounters for seat in encounter.seats))


def _loser_ids(encounter: StageEncounter) -> list[int]:
    """Everyone this encounter did NOT hand first place to.

    A drawn elimination match has no winner and therefore no loser -- it is a
    result the bracket cannot advance either, which is why nothing here invents
    one from the slot order.
    """
    winner = encounter.winner()
    return [] if winner is None else [seat.team_id for seat in encounter.seats if seat.team_id != winner]


@dataclass(frozen=True, slots=True)
class RankedPlayoffTeam:
    """One team of an elimination bracket; ``ranking`` 0 = no place yet."""

    team_id: int
    wins: int
    loses: int
    ranking: int

    @property
    def matches(self) -> int:
        return self.wins + self.loses


def _ranked_playoff_teams(data: dict[int, dict[str, int]]) -> list[RankedPlayoffTeam]:
    return [RankedPlayoffTeam(team_id, row["win"], row["lose"], row["placement"]) for team_id, row in data.items()]


def prepare_teams_for_playoffs_double_elimination(
    encounters: typing.Sequence[StageEncounter],
) -> list[RankedPlayoffTeam]:
    completed_encounters = _completed_encounters_in_finished_rounds(encounters)
    participants = _participants(completed_encounters)
    data: dict[int, dict[str, int]] = {
        participant: {"win": 0, "lose": 0, "placement": 0} for participant in participants
    }

    for encounter in completed_encounters:
        winner = encounter.winner()
        if winner is not None:
            data[winner]["win"] += 1
        for loser in _loser_ids(encounter):
            data[loser]["lose"] += 1

    lower_bracket_games: dict[int, list[StageEncounter]] = {}
    # Every team of the bracket, not just those that finished a match: a lower
    # seed can be knocked out before an upper one has played.
    global_placement = len(_participants(encounters))

    for encounter in [encounter for encounter in completed_encounters if encounter.round < 0]:
        lower_bracket_games.setdefault(encounter.round, []).append(encounter)

    for matches in lower_bracket_games.values():
        losers: list[int] = []
        for match in matches:
            losers.extend(_loser_ids(match))

        global_placement -= len(losers) - 1
        for loser in losers:
            data[loser]["placement"] = global_placement
        global_placement -= 1

    # The bronze result overrides the lower bracket's provisional 3rd/4th.
    _assign_final_round_placements(encounters, data)

    return _ranked_playoff_teams(data)


def prepare_teams_for_playoffs_single_elimination(
    encounters: typing.Sequence[StageEncounter],
) -> list[RankedPlayoffTeam]:
    completed_encounters = _completed_encounters_in_finished_rounds(encounters)
    participants = _participants(completed_encounters)

    data: dict[int, dict[str, int]] = {
        participant: {"win": 0, "lose": 0, "placement": 0} for participant in participants
    }
    round_of_loss: dict[int, int | None] = dict.fromkeys(participants)

    for encounter in completed_encounters:
        winner = encounter.winner()
        if winner is not None:
            data[winner]["win"] += 1
        for loser_id in _loser_ids(encounter):
            data[loser_id]["lose"] += 1
            if not encounter.third_place and round_of_loss[loser_id] is None:
                round_of_loss[loser_id] = encounter.round

    valid_rounds = [encounter.round for encounter in completed_encounters if encounter.round > 0]
    if not valid_rounds:
        return _ranked_playoff_teams(data)

    _assign_final_round_placements(encounters, data)

    round_losers: dict[int, list[int]] = defaultdict(list)
    for team_id, match_round in round_of_loss.items():
        if match_round is not None and data[team_id]["placement"] == 0:
            round_losers[match_round].append(team_id)

    # Placed from the bottom, the way the bracket eliminates: a round's losers
    # share the best place none of the teams still alive can take. Counting down
    # from 3rd made quarter-final losers 3rd while the semis were unplayed.
    place = len(_participants(encounters)) + 1
    for match_round in sorted(round_losers):
        place -= len(round_losers[match_round])
        for team_id in round_losers[match_round]:
            data[team_id]["placement"] = place

    return _ranked_playoff_teams(data)


PLAYOFF_CALCULATORS: dict[
    StageType,
    Callable[
        [typing.Sequence[StageEncounter]],
        list[RankedPlayoffTeam],
    ],
] = {
    StageType.SINGLE_ELIMINATION: prepare_teams_for_playoffs_single_elimination,
    StageType.DOUBLE_ELIMINATION: prepare_teams_for_playoffs_double_elimination,
}


def _stage_item_team_ids(stage_item: typing.Any | None) -> list[int]:
    if stage_item is None:
        return []

    team_ids: list[int] = []
    seen: set[int] = set()
    for stage_input in sorted(stage_item.inputs, key=lambda item: item.slot):
        if stage_input.team_id is None or stage_input.team_id in seen:
            continue
        team_ids.append(stage_input.team_id)
        seen.add(stage_input.team_id)
    return team_ids


def rank_group(
    stage: typing.Any,
    stage_item: typing.Any | None,
    encounters: typing.Sequence[StageEncounter],
    *,
    byes: typing.Sequence[tuple[int, int | None]] = (),
    for_pairing: bool = False,
) -> list[RankedStageTeam]:
    """One group's ranking on its results, before any pin.

    What the stored table is built from, and what a Swiss round is paired on:
    pairing must read real results, and must read them from the same snapshot
    that found the previous round closed -- never the stored table, which the
    standings job may have ranked a moment before that round's last result.
    """
    win_points, draw_points, loss_points = _scoring(stage)
    return prepare_teams_for_groups(
        encounters,
        seed_team_ids=_stage_item_team_ids(stage_item),
        byes=byes if stage.stage_type == StageType.SWISS else (),
        bye_points=win_points if stage.swiss_bye_points is None else stage.swiss_bye_points,
        win_points=win_points,
        draw_points=draw_points,
        loss_points=loss_points,
        tiebreak_order=_tiebreak_order(stage, for_pairing=for_pairing),
    )
