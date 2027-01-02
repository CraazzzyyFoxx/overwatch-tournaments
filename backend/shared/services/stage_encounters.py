"""What ``shared.domain.stage_ranking`` ranks a stage from: its encounters, byes and pins."""

import typing
from collections import defaultdict
from collections.abc import Collection

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.domain.bracket_roles import third_place_condition
from shared.domain.stage_ranking import ELIMINATION_STAGE_TYPES, GROUP_STAGE_TYPES, Seat, StageEncounter
from shared.domain.title_odds import Result
from shared.domain.tournament_utils import is_completed_encounter


async def _seats_by_encounter(session: AsyncSession, encounter_ids: typing.Sequence[int]) -> dict[int, list[Seat]]:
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


async def load_stage_encounters(session: AsyncSession, stage_id: int) -> list[StageEncounter]:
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
    seats = await _seats_by_encounter(session, [encounter.id for encounter, _, _ in rows])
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


async def load_results(session: AsyncSession, tournament_id: int) -> list[Result]:
    """Every confirmed result of the tournament's tables and brackets, as a step of the title odds keeps it."""
    encounter, position, stage = models.Encounter, models.BracketEncounter, models.Stage
    encounter_ids = (
        await session.scalars(
            sa.select(encounter.id)
            .join(position, position.encounter_id == encounter.id)
            .join(stage, stage.id == position.stage_id)
            .where(
                encounter.tournament_id == tournament_id,
                encounter.status == enums.EncounterStatus.COMPLETED,
                stage.stage_type.in_(GROUP_STAGE_TYPES | ELIMINATION_STAGE_TYPES),
            )
            .order_by(encounter.id)
        )
    ).all()
    seats = await _seats_by_encounter(session, encounter_ids)
    return [
        {
            "encounter_id": encounter_id,
            "winner": StageEncounter(encounter_id, 0, None, None, True, tuple(seats[encounter_id])).winner(),
            "teams": [seat.team_id for seat in seats[encounter_id]],
            "scores": [seat.score for seat in seats[encounter_id]],
        }
        for encounter_id in encounter_ids
    ]


async def bye_rounds_by_scope(
    session: AsyncSession, stage_ids: Collection[int]
) -> dict[tuple[int, int | None], list[tuple[int, int | None]]]:
    """Each group's (team, round) byes. Legacy byes have no round number."""
    if not stage_ids:
        return {}
    result = await session.execute(
        sa.select(
            models.SwissBye.stage_id, models.SwissBye.stage_item_id, models.SwissBye.team_id, models.SwissBye.round
        ).where(models.SwissBye.stage_id.in_(stage_ids))
    )
    rounds: defaultdict[tuple[int, int | None], list[tuple[int, int | None]]] = defaultdict(list)
    for stage_id, stage_item_id, team_id, round_number in result:
        rounds[(stage_id, stage_item_id)].append((team_id, round_number))
    return dict(rounds)


async def load_pins(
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
