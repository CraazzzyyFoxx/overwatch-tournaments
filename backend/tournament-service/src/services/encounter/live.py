"""When a series is in play: the one rule, in SQL and for a loaded row, and the signal that its room moved it.

Read by the browse, the organizer dashboard and the notification ticks, so it imports none of them.
"""

from __future__ import annotations

from datetime import datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.enums import EncounterStatus
from shared.services.encounter.participants import all_seats_ready
from shared.services.realtime import Resource, Scope, emit
from shared.services.scrim_scope import is_scrim_container

__all__ = ("MATCH_LIMIT", "encounter_is_live", "invalidate_encounter_lists", "live_condition", "room_began_at")

#: A match that began, or was due, longer ago than this is held up or abandoned: it is no longer waited for.
MATCH_LIMIT = timedelta(hours=3)


def room_began_at() -> sa.ColumnElement:
    """When ``Encounter``'s own room says it began: the first pick-ban, or the moment the last captain was ready.

    NULL before either. Hardly any match has a hand-set ``started_at``, so this is what a running one is known by; the
    signals are the ones that close the predictions (``prediction.py``).
    """
    encounter, room, ready = models.Encounter, models.PickBanSession, models.EncounterReadiness
    picks = (
        sa.select(sa.func.min(room.started_at))
        .where(room.encounter_id == encounter.id)
        .correlate(encounter)
        .scalar_subquery()
    )
    last_ready = (
        sa.select(sa.func.max(ready.created_at))
        .where(ready.encounter_id == encounter.id)
        .correlate(encounter)
        .scalar_subquery()
    )
    return sa.func.least(picks, sa.case((all_seats_ready(), last_ready)))


def live_condition(now: datetime) -> sa.ColumnElement[bool]:
    """A series in play: started and not ended, a game position reported, a pending match past its slot, or a room
    that began at most ``MATCH_LIMIT`` ago.

    Every branch is NULL-free, so ``NOT`` of it never drops a row. A decided series is never live, whatever its
    hand-set clock says, and that test comes first: the room subqueries run only for the undecided few.
    :func:`encounter_is_live` is this for one loaded row.
    """
    encounter = models.Encounter
    return sa.and_(
        encounter.status != EncounterStatus.COMPLETED,
        sa.or_(
            sa.and_(encounter.started_at.is_not(None), encounter.ended_at.is_(None)),
            sa.and_(encounter.status == EncounterStatus.PENDING, encounter.current_game_position.is_not(None)),
            sa.and_(
                encounter.status == EncounterStatus.PENDING,
                encounter.scheduled_at.is_not(None),
                encounter.scheduled_at <= now,
                encounter.ended_at.is_(None),
            ),
            sa.and_(
                encounter.ended_at.is_(None),
                sa.func.coalesce(room_began_at() >= now - MATCH_LIMIT, sa.false()),
            ),
        ),
    )


async def invalidate_encounter_lists(session: AsyncSession, encounter: models.Encounter) -> None:
    """The room moved what the encounter lists say of its series: that it is in play, or on which map. A mix's match
    and a scrim are on none of them. Rides the caller's transaction."""
    if encounter.tournament_id is None or await is_scrim_container(session, encounter.tournament_id):
        return
    await emit(
        session,
        scope=Scope.tournament(encounter.tournament_id),
        invalidates=[Resource.TOURNAMENT_ENCOUNTERS],
        entity_ids={"encounter_ids": [encounter.id]},
    )


def encounter_is_live(encounter: models.Encounter, now: datetime, room_began: datetime | None) -> bool:
    """:func:`live_condition` for one loaded row, given its :func:`room_began_at` -- the two must agree."""
    if encounter.status == EncounterStatus.COMPLETED:
        return False
    if encounter.status == EncounterStatus.PENDING and encounter.current_game_position is not None:
        return True
    if encounter.ended_at is not None:
        return False
    if encounter.started_at is not None:
        return True
    if (
        encounter.status == EncounterStatus.PENDING
        and encounter.scheduled_at is not None
        and encounter.scheduled_at <= now
    ):
        return True
    return room_began is not None and room_began >= now - MATCH_LIMIT
