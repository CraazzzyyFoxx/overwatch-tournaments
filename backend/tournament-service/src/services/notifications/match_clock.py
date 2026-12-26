"""Which matches the ticks may act on."""

from __future__ import annotations

from datetime import timedelta

import sqlalchemy as sa

from shared import models
from shared.core.enums import EncounterStatus

__all__ = ("SOON", "is_ahead", "is_public_pairing")

#: How long before its time a match is announced as about to start.
SOON = timedelta(minutes=15)


def is_ahead() -> sa.ColumnElement[bool]:
    """``Encounter`` is not decided, not ended by hand, and no map of it is marked as being played: the marks
    ``encounter_is_live`` goes by. Whether it has started is for the caller to ask."""
    encounter = models.Encounter
    return sa.and_(
        encounter.status != EncounterStatus.COMPLETED,
        encounter.ended_at.is_(None),
        sa.or_(encounter.status != EncounterStatus.PENDING, encounter.current_game_position.is_(None)),
    )


def is_public_pairing() -> sa.ColumnElement[bool]:
    """``Encounter`` has all its seats taken and is not part of a preview bracket."""
    encounter, seat, position, stage = models.Encounter, models.EncounterTeam, models.BracketEncounter, models.Stage
    seated = (
        sa.select(sa.func.count())
        .select_from(seat)
        .where(seat.encounter_id == encounter.id, seat.active.is_(True))
        .correlate(encounter)
        .scalar_subquery()
    )
    preview = (
        sa.select(position.encounter_id)
        .join(stage, stage.id == position.stage_id)
        .where(position.encounter_id == encounter.id, stage.is_published.is_(False))
        .correlate(encounter)
        .exists()
    )
    return sa.and_(seated >= encounter.slot_count, ~preview)
