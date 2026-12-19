"""A stage's planned round starts.

Stored per round (``tournament.stage_round_schedule``), written onto the round's not-started matches when the plan
changes, and stamped on the matches a generator creates later -- so a Swiss round that does not exist yet is
scheduled ahead, in every group alike.

Both sides run under the tournament row lock the standings/bracket workers hold for a whole generation
(``TournamentRepository.lock_for_computation``) plus the stage lock admin generation takes: a plan saved while a
round is being generated waits for its matches and then rewrites them too.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums

__all__ = ("apply_round_schedule", "planned_round_starts")


async def planned_round_starts(session: AsyncSession, stage_id: int | None) -> dict[int, datetime]:
    """The plan as committed now: a fresh read, never the (possibly preloaded, stale) relationship."""
    if stage_id is None:
        return {}
    rows = await session.execute(
        select(models.StageRoundSchedule.round, models.StageRoundSchedule.starts_at).where(
            models.StageRoundSchedule.stage_id == stage_id
        )
    )
    return dict(rows.all())


async def apply_round_schedule(
    session: AsyncSession,
    stage: models.Stage,
    rounds: Mapping[int, datetime | None],
    *,
    keep_encounter_ids: Collection[int] = (),
) -> list[models.Encounter]:
    """Store the plan of the named rounds and move their not-started matches to it; the moved matches are returned.

    ``None`` drops a round's plan and clears its matches' time. Started and completed matches keep theirs.
    """
    existing = {row.round: row for row in stage.round_schedule_rows}
    for round_number, starts_at in rounds.items():
        row = existing.get(round_number)
        if starts_at is None:
            if row is not None:
                stage.round_schedule_rows.remove(row)
        elif row is not None:
            row.starts_at = starts_at
        else:
            stage.round_schedule_rows.append(models.StageRoundSchedule(round=round_number, starts_at=starts_at))
    if not rounds:
        return []

    query = (
        select(models.Encounter, models.BracketEncounter.round)
        .join(models.BracketEncounter, models.BracketEncounter.encounter_id == models.Encounter.id)
        .where(
            models.BracketEncounter.stage_id == stage.id,
            models.BracketEncounter.round.in_(list(rounds)),
            models.Encounter.started_at.is_(None),
            models.Encounter.status != enums.EncounterStatus.COMPLETED,
        )
    )
    if keep_encounter_ids:
        query = query.where(models.Encounter.id.not_in(list(keep_encounter_ids)))
    moved: list[models.Encounter] = []
    for encounter, round_number in (await session.execute(query)).all():
        target = rounds[round_number]
        if encounter.scheduled_at != target:
            encounter.scheduled_at = target
            moved.append(encounter)
    return moved
