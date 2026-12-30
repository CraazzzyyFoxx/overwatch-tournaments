import types
import typing
from collections import defaultdict
from dataclasses import dataclass

import sqlalchemy as sa
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.strategy_options import _AbstractLoad

from shared import models
from shared.core import enums, utils
from shared.core.enums import StageType
from shared.domain.bracket.swiss import SwissThresholds
from shared.domain.bracket_roles import third_place_condition
from shared.domain.encounter_scoring import GameLine, ScoringRules, TeamTotals, compile_rules, team_totals
from shared.domain.stage.pins import apply_pins
from shared.domain.stage_ranking import (
    ELIMINATION_STAGE_TYPES,
    FFA_STAGE_TYPES,
    GROUP_STAGE_TYPES,
    PLAYOFF_CALCULATORS,
    RankedPlayoffTeam,
    RankedStageTeam,
    Seat,
    StageEncounter,
    _completed_encounters_in_finished_rounds,
    _pin_group_table,
    _sort_ranked_teams,
    _stage_item_team_ids,
    _tiebreak_order,
    prepare_teams_for_playoffs_single_elimination,
    rank_group,
)
from shared.domain.tournament_utils import is_completed_encounter, sort_bracket_matches
from shared.repository import EncounterRepository, StandingRepository, TeamRepository, TournamentRepository
from shared.services.participant_result import write_participant_results
from src.services.bracket.swiss_state import bye_rounds_by_scope, stopped_scopes
from src.services.encounter.ffa import ffa_encounter_service
from src.services.individual_swiss.standings import recalculate_individual_stage
from src.services.notifications.lifecycle import lifecycle_notifier

DEFAULT_STAGE_MAX_ROUNDS = 5


def _entity_requested(in_entities: list[str], entity: str) -> bool:
    return entity in in_entities or any(item.startswith(f"{entity}.") for item in in_entities)


def standing_entities(in_entities: list[str]) -> list[_AbstractLoad]:
    entities: list[_AbstractLoad] = []
    stage_entity = sa.orm.selectinload(models.Standing.stage)
    stage_item_entity = sa.orm.selectinload(models.Standing.stage_item)
    entities.append(stage_entity)
    entities.append(stage_item_entity)

    if "tournament" in in_entities:
        entities.append(sa.orm.selectinload(models.Standing.tournament))
    if _entity_requested(in_entities, "team"):
        team_entity = sa.orm.selectinload(models.Standing.team)
        entities.append(team_entity)
        entities.extend(TeamRepository.team_entities(utils.prepare_entities(in_entities, "team"), team_entity))
    return entities


def _stage_max_rounds(stage: models.Stage) -> int:
    raw_value = getattr(stage, "max_rounds", DEFAULT_STAGE_MAX_ROUNDS)
    try:
        value = int(raw_value)
    except TypeError, ValueError:
        return DEFAULT_STAGE_MAX_ROUNDS
    return max(1, value)


def _swiss_scope_completed(total: int, completed: int, max_round: int, max_rounds: int) -> bool:
    return total > 0 and completed == total and max_round >= max_rounds


def stage_rules(stage: models.Stage) -> ScoringRules:
    """The stage's compiled ``encounter.scoring_rule`` -- the same row every
    encounter of the stage points at, so the table and the cards agree by
    construction."""
    return compile_rules(stage.scoring_rule)


#: A table with no pins: the default of every stage builder.
_EMPTY: typing.Mapping[int, int] = types.MappingProxyType({})


def _infer_stage_type_from_encounters(
    encounters: typing.Sequence[StageEncounter],
) -> StageType:
    has_negative = any(encounter.round < 0 for encounter in encounters)
    return StageType.DOUBLE_ELIMINATION if has_negative else StageType.SINGLE_ELIMINATION


def _build_group_stage_standings(
    tournament: models.Tournament,
    stage: models.Stage,
    stage_item: models.StageItem | None,
    encounters: typing.Sequence[StageEncounter],
    *,
    pins: typing.Mapping[int, int] = _EMPTY,
    byes: typing.Sequence[tuple[int, int | None]] = (),
) -> list[models.Standing]:
    if not encounters and not _stage_item_team_ids(stage_item):
        return []

    tiebreak_order = _tiebreak_order(stage)
    thresholds = SwissThresholds.of(stage) if stage.stage_type == StageType.SWISS else SwissThresholds()
    teams = rank_group(stage, stage_item, encounters, byes=byes)
    # Pinned after ranking, never inside ``rank_group``: that one also feeds the
    # Swiss pairing, which must pair on real results.
    teams, pinned = _pin_group_table(teams, pins, tiebreak_order=tiebreak_order)

    standings: list[models.Standing] = []
    for position, team in enumerate(teams, 1):
        standings.append(
            models.Standing(
                tournament_id=tournament.id,
                team_id=team.team_id,
                stage_id=stage.id,
                stage_item_id=stage_item.id if stage_item is not None else None,
                position=position,
                overall_position=0,
                matches=team.matches,
                win=team.wins,
                draw=team.draws,
                lose=team.loses,
                points=team.points,
                buchholz=team.median_buchholz,
                full_buchholz=team.buchholz,
                tie_group=team.tie_group,
                tb=team.head_to_head,
                is_pinned=team.team_id in pinned,
                swiss_status=thresholds.status(team.wins + team.byes, team.loses),
                progressive_rounds=team.progressive_rounds,
                score_differential=team.score_differential,
                stage=stage,
                stage_item=stage_item,
            )
        )
    return standings


def _ranking_stats(row: TeamTotals, rules: ScoringRules) -> dict[str, float]:
    """Column sums oriented so that more is better for every key.

    ``_metric_value`` sorts descending, so a ``better="lower"`` column (deaths,
    penalties) is negated here rather than inside the sort -- exactly what
    ``ffa_last_placement`` does, and for the same reason.
    """
    return {
        column.key: -row.stats.get(column.key, 0.0) if column.better == "lower" else row.stats.get(column.key, 0.0)
        for column in rules.columns
    }


def _build_ffa_stage_standings(
    tournament: models.Tournament,
    stage: models.Stage,
    stage_item: models.StageItem,
    participant_ids: typing.Sequence[int],
    games: typing.Sequence[typing.Sequence[GameLine]],
    *,
    pins: typing.Mapping[int, int] = _EMPTY,
) -> list[models.Standing]:
    """Rank one FFA group: its roster plus every confirmed game of its lobbies.

    The group is the table, so the roster comes from BOTH the seed inputs and
    the teams actually seated in a lobby -- a team moved into a lobby by hand
    still belongs in the standing.
    """
    seed_ids = list(dict.fromkeys([*_stage_item_team_ids(stage_item), *participant_ids]))
    if not seed_ids:
        return []

    rules = stage_rules(stage)
    totals = team_totals(seed_ids, games, rules)
    teams = [
        RankedStageTeam(
            team_id=row.team_id,
            matches=row.games,
            wins=row.wins,
            points=row.points,
            ffa_stats=_ranking_stats(row, rules),
            ffa_best_placement=row.best_placement,
            ffa_last_placement=row.last_placement,
        )
        for row in totals.values()
    ]
    order = _tiebreak_order(stage, rules=rules)
    ordered, pinned = _pin_group_table(_sort_ranked_teams(teams, tiebreak_order=order), pins, tiebreak_order=order)
    return [
        models.Standing(
            tournament_id=tournament.id,
            team_id=team.team_id,
            stage_id=stage.id,
            stage_item_id=stage_item.id,
            position=position,
            overall_position=0,
            matches=team.matches,
            win=team.wins,
            draw=0,
            lose=0,
            points=team.points,
            # Not a Buchholz: app-service and stats-service read ``buchholz IS
            # NULL`` as "playoff row" (Standing.buchholz). An ffa league is a
            # group stage, so its rows must read as group rows.
            buchholz=0.0,
            full_buchholz=None,
            tie_group=team.tie_group,
            tb=None,
            is_pinned=team.team_id in pinned,
            score_differential=None,
            stage=stage,
            stage_item=stage_item,
        )
        for position, team in enumerate(ordered, 1)
    ]


def _build_elimination_stage_standings(
    tournament: models.Tournament,
    stage: models.Stage,
    encounters: typing.Sequence[StageEncounter],
    *,
    pins: typing.Mapping[int, int] = _EMPTY,
) -> list[models.Standing]:
    seed_team_ids: list[int] = []
    seen: set[int] = set()
    for item in sorted(stage.items, key=lambda it: (it.order, it.id)):
        for inp in sorted(item.inputs, key=lambda i: i.slot):
            if inp.team_id is not None and inp.team_id not in seen:
                seed_team_ids.append(inp.team_id)
                seen.add(inp.team_id)

    if not encounters and not seed_team_ids:
        return []

    teams: list[RankedPlayoffTeam] = []
    if encounters:
        stage_type = stage.stage_type or _infer_stage_type_from_encounters(encounters)
        calculator = PLAYOFF_CALCULATORS.get(stage_type, prepare_teams_for_playoffs_single_elimination)
        teams = calculator(encounters)
    by_id = {team.team_id: team for team in teams}
    ranked = sorted(
        ((team.team_id, team.ranking) for team in teams),
        key=lambda item: (item[1] <= 0, item[1], item[0]),
    )
    # Teams that have not played any completed match yet get a placeholder row
    # at position 0 -- unless a pin seats them (a team disqualified unplayed).
    ranked.extend((team_id, 0) for team_id in seed_team_ids if team_id not in by_id)

    standings: list[models.Standing] = []
    for team_id, position, is_pinned in apply_pins(ranked, pins):
        team = by_id.get(team_id)
        standings.append(
            models.Standing(
                tournament_id=tournament.id,
                team_id=team_id,
                stage_id=stage.id,
                stage_item_id=None,
                position=position,
                overall_position=position,
                matches=team.matches if team is not None else 0,
                win=team.wins if team is not None else 0,
                draw=0,
                lose=team.loses if team is not None else 0,
                points=0,
                buchholz=None,
                tb=None,
                is_pinned=is_pinned,
                stage=stage,
            )
        )
    return standings


def _sort_for_overall(standings: list[models.Standing], stage_order: dict[int, int]) -> list[models.Standing]:
    """Order rows for the overall table, honouring each stage's own ranking.

    ``position`` was already computed with the stage's configured
    ``tiebreak_order``, so it — not a second, hard-coded points/tb/buchholz
    cascade — decides who is ahead inside a stage. Points/tb/buchholz only
    break ties between equal positions in *different* groups.
    """
    return sorted(
        standings,
        key=lambda standing: (
            stage_order.get(standing.stage_id or 0, 0),
            -standing.position,
            standing.points,
            standing.tb or 0,
            standing.buchholz or 0,
        ),
        reverse=True,
    )


def calculate_overall_positions(
    standings: list[models.Standing],
    stages: list[models.Stage],
) -> list[models.Standing]:
    stage_order = {stage.id: stage.order for stage in stages}

    # A standing with zero completed matches stays at the placeholder 0: ranking
    # it would fabricate a "1st place" from seed/tiebreak order alone. Gated per
    # team/stage, not on reaching a playoff stage, because league tournaments have
    # none and still need overall standings as soon as teams play. A pinned row is
    # the organizer's decision, not a result, so it ranks regardless.
    rankable = [standing for standing in standings if standing.matches > 0 or standing.is_pinned]

    playoff_standings = [
        standing
        for standing in rankable
        if standing.stage is not None and standing.stage.stage_type in ELIMINATION_STAGE_TYPES
    ]
    progressed_team_ids = {standing.team_id for standing in playoff_standings}

    if playoff_standings:
        for standing in playoff_standings:
            standing.overall_position = standing.position

        playoff_team_count = len(progressed_team_ids)

        remaining = _sort_for_overall(
            [standing for standing in rankable if standing.team_id not in progressed_team_ids],
            stage_order,
        )
        next_position = playoff_team_count + 1
        for standing in remaining:
            standing.overall_position = next_position
            next_position += 1
        return standings

    # Rank teams, not participation rows: across consecutive group stages one
    # team owns several standings, and numbering all of them lets a single team
    # occupy two podium places. Only its latest stage row represents its final
    # achievement; the earlier ones stay unranked.
    def stage_rank(standing: models.Standing) -> tuple[int, int]:
        return stage_order.get(standing.stage_id or 0, 0), standing.stage_id or 0

    latest_by_team: dict[int, models.Standing] = {}
    for standing in rankable:
        standing.overall_position = 0
        current = latest_by_team.get(standing.team_id)
        if current is None or stage_rank(standing) > stage_rank(current):
            latest_by_team[standing.team_id] = standing

    remaining = _sort_for_overall(list(latest_by_team.values()), stage_order)
    for position, standing in enumerate(remaining, start=1):
        standing.overall_position = position
    # Return every standing, not just the ranked subset: unrankable (0-match)
    # rows still need to reach the caller's write.
    return standings


def sort_matches(
    matches: typing.Sequence[StageEncounter],
) -> list[StageEncounter]:
    """Sort bracket matches with the shared helper every service uses."""
    return sort_bracket_matches(matches)


#: Everything ``calculate_for_tournament`` walks: stages, their items, and each
#: item's seed inputs.
_STANDINGS_TOURNAMENT_LOAD = (
    selectinload(models.Tournament.stages).selectinload(models.Stage.items).selectinload(models.StageItem.inputs),
)

#: A standing row's identity, the columns of ``uq_standing_tournament_stage_item_team`` within one tournament.
_STANDING_KEY = ("stage_id", "stage_item_id", "team_id")
#: Everything a recalculation writes on a row besides its identity.
_STANDING_VALUES = (
    "position",
    "overall_position",
    "matches",
    "win",
    "draw",
    "lose",
    "points",
    "buchholz",
    "full_buchholz",
    "tie_group",
    "tb",
    "score_differential",
    "is_pinned",
    "swiss_status",
    "progressive_rounds",
)


@dataclass(slots=True)
class StandingsRecalculation:
    """One recalculation's outcome."""

    #: ``None`` when the tournament is gone.
    tournament: models.Tournament | None
    #: The computed rows (not session-bound).
    standings: list[models.Standing]
    #: Whether anything was written: a standing row.
    changed: bool
    #: Each group and elimination stage's encounters as they were ranked, by stage id.
    encounters: dict[int, list[StageEncounter]]
    #: The stages whose encounters say they are finished (the rule of ``_completed_stage_ids``).
    completed_stage_ids: frozenset[int]


class StandingsService:
    def __init__(
        self,
        *,
        standing_repo: StandingRepository = StandingRepository(),
        tournament_repo: TournamentRepository = TournamentRepository(),
        encounter_repo: EncounterRepository = EncounterRepository(),
    ) -> None:
        self.standing_repo = standing_repo
        self.tournament_repo = tournament_repo
        self.encounter_repo = encounter_repo

    async def get_by_tournament(
        self, session: AsyncSession, tournament_id: int, entities: list[str]
    ) -> typing.Sequence[models.Standing]:
        query = (
            self.standing_repo.select()
            .options(*standing_entities(entities))
            .where(sa.and_(models.Standing.tournament_id == tournament_id))
            .order_by(
                models.Standing.overall_position.desc(),
                models.Standing.stage_id.asc().nullslast(),
                models.Standing.stage_item_id.asc().nullslast(),
                models.Standing.position.asc(),
            )
        )
        result = await session.execute(query)
        standings = result.scalars().all()
        logger.debug(f"Retrieved {len(standings)} standings for tournament {tournament_id}")
        return standings

    async def _seats_by_encounter(
        self, session: AsyncSession, encounter_ids: typing.Sequence[int]
    ) -> dict[int, list[Seat]]:
        """The live seats of each encounter, in slot order."""
        seats: defaultdict[int, list[Seat]] = defaultdict(list)
        if not encounter_ids:
            return seats
        rows = await session.execute(
            sa.select(models.EncounterTeam)
            .where(
                models.EncounterTeam.encounter_id.in_(tuple(encounter_ids)),
                models.EncounterTeam.active.is_(True),
                models.EncounterTeam.team_id.is_not(None),
            )
            .order_by(models.EncounterTeam.encounter_id, models.EncounterTeam.slot)
        )
        for row in rows.scalars():
            seats[row.encounter_id].append(
                Seat(team_id=row.team_id, slot=row.slot, score=row.score, placement=row.placement)
            )
        return seats

    async def load_stage_encounters(self, session: AsyncSession, stage_id: int) -> list[StageEncounter]:
        """One stage's encounters, flattened for the ranking engine.

        Load bracket positions and roles together, then fetch the live seats in bulk.
        """
        rows = (
            await session.execute(
                sa.select(
                    models.Encounter,
                    models.BracketEncounter,
                    third_place_condition(models.BracketEncounter.encounter_id, models.BracketEncounter.round),
                )
                .join(models.BracketEncounter, models.BracketEncounter.encounter_id == models.Encounter.id)
                .where(models.BracketEncounter.stage_id == stage_id)
                .order_by(models.Encounter.id)
            )
        ).all()
        seats = await self._seats_by_encounter(session, [encounter.id for encounter, _, _ in rows])
        return [
            StageEncounter(
                id=encounter.id,
                round=position.round,
                stage_id=position.stage_id,
                stage_item_id=position.stage_item_id,
                completed=is_completed_encounter(encounter),
                seats=tuple(seats.get(encounter.id, ())),
                third_place=third_place,
            )
            for encounter, position, third_place in rows
        ]

    async def get_completed_match_history_by_tournament(
        self,
        session: AsyncSession,
        tournament_id: int,
    ) -> list[tuple[models.Encounter, models.BracketEncounter]]:
        """Completed encounters of *closed* rounds, for the standings history.

        Deliberately the same set the ranking engine counts
        (:func:`_completed_encounters_in_finished_rounds`): the embedded
        ``matches_history`` feeds the FORM column, which sits in the same row as
        W·D·L / points / Buchholz. Serving every completed encounter would run
        FORM a round ahead of its own row — a ``W`` chip with zero wins while the
        rest of its round has not reported.

        Open encounters are selected too (not filtered in SQL): a round is only
        closed if *none* of its playable encounters is still open, which cannot
        be seen from the completed ones alone. Rounds are scoped per
        (stage, stage_item) — the same scope ``_history_for_standing`` slices by
        — so an unfinished round in group A cannot hide group B's results.

        The bracket position rides along: the caller renders the round and the
        scope off it, and an encounter with no position (a scrim, a mix) is not
        part of any stage's history and never enters the join.
        """
        query = (
            sa.select(
                models.Encounter,
                models.BracketEncounter,
                third_place_condition(models.BracketEncounter.encounter_id, models.BracketEncounter.round),
            )
            .join(models.BracketEncounter, models.BracketEncounter.encounter_id == models.Encounter.id)
            .options(selectinload(models.Encounter.teams))
            .where(models.Encounter.tournament_id == tournament_id)
            .order_by(
                models.BracketEncounter.stage_id.asc().nullslast(),
                models.BracketEncounter.stage_item_id.asc().nullslast(),
                sa.func.abs(models.BracketEncounter.round).asc(),
                models.BracketEncounter.round.desc(),
                models.Encounter.id.asc(),
            )
        )
        rows = (await session.execute(query)).all()
        by_id = {encounter.id: (encounter, position) for encounter, position, _ in rows}
        by_scope: defaultdict[tuple[int | None, int | None], list[StageEncounter]] = defaultdict(list)
        for encounter, position, third_place in rows:
            by_scope[(position.stage_id, position.stage_item_id)].append(
                StageEncounter(
                    id=encounter.id,
                    round=position.round,
                    stage_id=position.stage_id,
                    stage_item_id=position.stage_item_id,
                    completed=is_completed_encounter(encounter),
                    # Off the ``teams`` the query already loaded: the read path renders them too.
                    seats=tuple(
                        Seat(team_id=row.team_id, slot=row.slot, score=row.score, placement=row.placement)
                        for row in sorted(encounter.teams, key=lambda row: row.slot)
                        if row.active and row.team_id is not None
                    ),
                    third_place=third_place,
                )
            )
        # Groups are keyed by the leading ORDER BY columns and each keeps its
        # rows' relative order, so concatenating them restores the query order.
        return [
            by_id[flat.id]
            for scope_encounters in by_scope.values()
            for flat in _completed_encounters_in_finished_rounds(scope_encounters)
        ]

    async def _write_standings(
        self, session: AsyncSession, tournament_id: int, standings: typing.Sequence[models.Standing]
    ) -> bool:
        """Make the stored table equal ``standings``; ``False`` when it already was and nothing was written.

        Rows are matched on ``uq_standing_tournament_stage_item_team``'s key: a changed row is updated in place, a
        new one inserted, a vanished one deleted. One statement each, all in the caller's transaction, so a reader
        sees the old table or the new one, never a mix. Ids survive a recalculation.
        """
        table = models.Standing
        columns = [getattr(table, name) for name in (*_STANDING_KEY, *_STANDING_VALUES)]
        result = await session.execute(sa.select(table.id, *columns).where(table.tournament_id == tournament_id))
        stored = {tuple(row[1:4]): (row[0], tuple(row[4:])) for row in result}
        inserts: list[dict[str, typing.Any]] = []
        updates: list[dict[str, typing.Any]] = []
        for standing in standings:
            key = tuple(getattr(standing, name) for name in _STANDING_KEY)
            values = {name: getattr(standing, name) for name in _STANDING_VALUES}
            old = stored.pop(key, None)
            if old is None:
                inserts.append({"tournament_id": tournament_id, **dict(zip(_STANDING_KEY, key, strict=True)), **values})
            elif old[1] != tuple(values.values()):
                updates.append({"id": old[0], **values})
        await self.standing_repo.write_diff(
            session,
            delete_ids=[row_id for row_id, _ in stored.values()],
            updates=updates,
            inserts=inserts,
        )
        return bool(stored or updates or inserts)

    async def get_tournament_for_standings(
        self,
        session: AsyncSession,
        tournament_id: int,
    ) -> models.Tournament | None:
        return await self.tournament_repo.get(session, tournament_id, options=_STANDINGS_TOURNAMENT_LOAD)

    async def recalculate_for_tournament(
        self,
        session: AsyncSession,
        tournament_id: int,
        *,
        commit: bool = True,
    ) -> StandingsRecalculation:
        """Rebuild a tournament's standings atomically: readers never observe a half-written table."""
        tournament = await self.get_tournament_for_standings(session, tournament_id)
        if tournament is None:
            return StandingsRecalculation(
                tournament=None, standings=[], changed=False, encounters={}, completed_stage_ids=frozenset()
            )
        return await self.calculate_for_tournament(session, tournament, commit=commit)

    async def _completed_stage_ids(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        standings: typing.Sequence[models.Standing],
    ) -> frozenset[int]:
        """The stages the standings say are finished; ``FlowNodeService.sync_stage_completion`` moves their nodes.

        A stage is considered completed when every encounter that belongs to it
        has ``status == COMPLETED``. Stages without any encounters are treated
        as not-completed (nothing to finish).

        A Swiss scope is done once its rounds are played and either
        ``max_rounds`` is reached, it ran out of pairings, or its thresholds
        left fewer than two teams undecided (read off ``standings``).

        ``INDIVIDUAL_SWISS`` stages are included -- the qualification lock reads the rule -- but the worker never
        completes them.
        """
        stages = getattr(tournament, "stages", []) or []
        if not stages:
            return frozenset()

        stage_ids = [s.id for s in stages]
        counts_result = await session.execute(
            sa.select(
                models.BracketEncounter.stage_id,
                models.BracketEncounter.stage_item_id,
                sa.func.count(models.Encounter.id).label("total"),
                sa.func.sum(
                    sa.case(
                        (
                            models.Encounter.status == enums.EncounterStatus.COMPLETED,
                            1,
                        ),
                        else_=0,
                    )
                ).label("completed"),
                sa.func.coalesce(sa.func.max(models.BracketEncounter.round), 0).label("max_round"),
            )
            .join(models.Encounter, models.Encounter.id == models.BracketEncounter.encounter_id)
            .where(models.BracketEncounter.stage_id.in_(stage_ids))
            .group_by(models.BracketEncounter.stage_id, models.BracketEncounter.stage_item_id)
        )
        rows_by_stage: dict[int, list[tuple[int | None, int, int, int]]] = defaultdict(list)
        for row in counts_result:
            rows_by_stage[row.stage_id].append(
                (
                    getattr(row, "stage_item_id", None),
                    int(row.total or 0),
                    int(row.completed or 0),
                    int(row.max_round or 0),
                )
            )
        stopped = await stopped_scopes(session, [stage.id for stage in stages if stage.stage_type == StageType.SWISS])
        undecided: defaultdict[tuple[int | None, int | None], int] = defaultdict(int)
        for row in standings:
            if row.swiss_status is None:
                undecided[(row.stage_id, row.stage_item_id)] += 1
        done: set[int] = set()
        for stage in stages:
            stage_rows = rows_by_stage.get(stage.id, [])
            if stage.stage_type == StageType.SWISS:
                rows_by_item = {
                    stage_item_id: (total, completed, max_round)
                    for stage_item_id, total, completed, max_round in stage_rows
                }
                item_scopes = [
                    (item.id, *rows_by_item.get(item.id, (0, 0, 0))) for item in (getattr(stage, "items", []) or [])
                ]
                extra_scopes = [
                    (None, total, completed, max_round)
                    for stage_item_id, total, completed, max_round in stage_rows
                    if stage_item_id is None
                ]
                scopes = item_scopes or extra_scopes
                thresholds = SwissThresholds.of(stage)
                should_be_completed = bool(scopes) and all(
                    (stage.id, stage_item_id) in stopped
                    or _swiss_scope_completed(total, completed, max_round, _stage_max_rounds(stage))
                    or (
                        bool(thresholds)
                        and total > 0
                        and completed == total
                        and undecided[(stage.id, stage_item_id)] < 2
                    )
                    for stage_item_id, total, completed, max_round in scopes
                )
            elif stage.stage_type == StageType.INDIVIDUAL_SWISS:
                # Done once its last round exists and every round is closed; a closed round before that waits for
                # the next one.
                total = sum(row_total for _, row_total, _, _ in stage_rows)
                completed = sum(row_completed for _, _, row_completed, _ in stage_rows)
                should_be_completed = (
                    total > 0
                    and completed == total
                    and max((max_round for _, _, _, max_round in stage_rows), default=0) >= _stage_max_rounds(stage)
                )
            else:
                total = sum(row_total for _, row_total, _, _ in stage_rows)
                completed = sum(row_completed for _, _, row_completed, _ in stage_rows)
                should_be_completed = total > 0 and completed == total
            if should_be_completed:
                done.add(stage.id)
        return frozenset(done)

    async def get_pins_by_table(
        self,
        session: AsyncSession,
        tournament_id: int,
    ) -> dict[tuple[int, int | None], dict[int, int]]:
        """Every pin of the tournament: ``(stage_id, stage_item_id) -> {team_id: position}``."""
        result = await session.execute(
            sa.select(
                models.StandingPin.stage_id,
                models.StandingPin.stage_item_id,
                models.StandingPin.team_id,
                models.StandingPin.position,
            ).where(models.StandingPin.tournament_id == tournament_id)
        )
        pins: defaultdict[tuple[int, int | None], dict[int, int]] = defaultdict(dict)
        for stage_id, stage_item_id, team_id, position in result.all():
            pins[(stage_id, stage_item_id)][team_id] = position
        return pins

    async def calculate_for_tournament(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        *,
        commit: bool = True,
    ) -> StandingsRecalculation:
        stages = sorted(getattr(tournament, "stages", []) or [], key=lambda stage: stage.order)
        pins = await self.get_pins_by_table(session, tournament.id)
        byes = await bye_rounds_by_scope(session, [stage.id for stage in stages if stage.stage_type == StageType.SWISS])
        all_standings: list[models.Standing] = []
        encounters: dict[int, list[StageEncounter]] = {}
        personal_changed = False

        for stage in stages:
            # Loaded per branch, not up front: an FFA stage ranks from its game
            # results, so fetching its lobbies here would be a query per stage
            # whose rows nothing reads.
            if stage.stage_type in GROUP_STAGE_TYPES:
                stage_encounters = encounters[stage.id] = sort_matches(
                    await self.load_stage_encounters(session, stage.id)
                )
                stage_items = sorted(stage.items, key=lambda item: item.order) if stage.items else []
                if stage_items:
                    for stage_item in stage_items:
                        item_encounters = [
                            encounter for encounter in stage_encounters if encounter.stage_item_id == stage_item.id
                        ]
                        all_standings.extend(
                            _build_group_stage_standings(
                                tournament,
                                stage,
                                stage_item,
                                item_encounters,
                                pins=pins.get((stage.id, stage_item.id), _EMPTY),
                                byes=byes.get((stage.id, stage_item.id), ()),
                            )
                        )
                else:
                    all_standings.extend(
                        _build_group_stage_standings(
                            tournament,
                            stage,
                            None,
                            stage_encounters,
                            pins=pins.get((stage.id, None), _EMPTY),
                            byes=byes.get((stage.id, None), ()),
                        )
                    )
            elif stage.stage_type in ELIMINATION_STAGE_TYPES:
                stage_encounters = encounters[stage.id] = sort_matches(
                    await self.load_stage_encounters(session, stage.id)
                )
                all_standings.extend(
                    _build_elimination_stage_standings(
                        tournament, stage, stage_encounters, pins=pins.get((stage.id, None), _EMPTY)
                    )
                )
            elif stage.stage_type in FFA_STAGE_TYPES:
                results = await ffa_encounter_service.load_stage_results(session, stage.id)
                for stage_item in sorted(stage.items or [], key=lambda item: item.order):
                    all_standings.extend(
                        _build_ffa_stage_standings(
                            tournament,
                            stage,
                            stage_item,
                            results.participant_ids(stage_item.id),
                            results.games(stage_item.id),
                            pins=pins.get((stage.id, stage_item.id), _EMPTY),
                        )
                    )
            elif stage.stage_type == StageType.INDIVIDUAL_SWISS:
                personal_changed = await recalculate_individual_stage(session, stage, tournament) or personal_changed

        final_standings = calculate_overall_positions(all_standings, stages)
        changed = await self._write_standings(session, tournament.id, final_standings) or personal_changed
        completed_stage_ids = await self._completed_stage_ids(session, tournament, final_standings)
        if changed and tournament.is_finished:
            # A standings correction of a finished tournament (spec §4.7).
            await write_participant_results(session, tournament.id)
            await lifecycle_notifier.on_results_written(session, tournament)
        if commit:
            await session.commit()
        else:
            await session.flush()
        logger.info(f"Stage-first standings calculated for tournament {tournament.id} (changed={changed})")
        return StandingsRecalculation(
            tournament=tournament,
            standings=final_standings,
            changed=changed,
            encounters=encounters,
            completed_stage_ids=completed_stage_ids,
        )


standings_service = StandingsService()
