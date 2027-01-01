"""Who wins mixes, counted per player across communities.

Not exported from ``shared.repository``: it reads by the visibility rules of ``shared.services``, which import the
repositories.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from shared import models
from shared.domain.workspace_tier import VERIFIED_STATUSES
from shared.services.tournament.visibility import community_scope

__all__ = ("MixRatingRepository",)


def _seats(discipline: str, workspace_id: int | None) -> sa.Subquery:
    """A row per seat of every recorded mix round of ``discipline``: whose it was and both sides' scores.

    ``workspace_id=None`` is the communities the public rating shows: verified, not hidden and running this game. The
    caller gates an id.
    """
    seat, encounter = models.EncounterTeamMember, models.Encounter
    side, other = models.EncounterTeam, aliased(models.EncounterTeam)
    query = (
        sa.select(
            models.WorkspaceMember.player_id,
            encounter.id.label("encounter_id"),
            encounter.custom_game_id,
            encounter.created_at,
            encounter.confirmed_at,
            side.score.label("own_score"),
            other.score.label("other_score"),
        )
        .select_from(seat)
        # Stated although the seat implies it: ``CustomGameRoundRepository.seat_rows_select`` says why.
        .join(side, sa.and_(side.id == seat.encounter_team_id, side.encounter_id == seat.encounter_id))
        .join(encounter, encounter.id == seat.encounter_id)
        .join(models.CustomGameRound, models.CustomGameRound.encounter_id == encounter.id)
        .join(other, sa.and_(other.encounter_id == encounter.id, other.id != side.id))
        .join(models.WorkspaceMember, models.WorkspaceMember.id == seat.workspace_member_id)
        .where(encounter.discipline == discipline, community_scope(encounter.workspace_id, workspace_id))
    )
    if workspace_id is None:
        workspace = models.Workspace
        query = query.where(
            encounter.workspace_id.in_(
                sa.select(workspace.id).where(
                    workspace.verification_status.in_(VERIFIED_STATUSES),
                    sa.literal(discipline) == sa.any_(workspace.disciplines_enabled),
                )
            )
        )
    return query.subquery("mix_seat")


class MixRatingRepository:
    async def win_tallies(
        self, session: AsyncSession, *, discipline: str, workspace_id: int | None
    ) -> Sequence[sa.Row]:
        """``(player_id, games, wins)`` of everybody who played a recorded mix match."""
        seat = _seats(discipline, workspace_id).c
        return (
            await session.execute(
                sa.select(
                    seat.player_id,
                    sa.func.count().label("games"),
                    sa.func.count().filter(seat.own_score > seat.other_score).label("wins"),
                ).group_by(seat.player_id)
            )
        ).all()

    async def last_matches(
        self, session: AsyncSession, *, player_id: int, discipline: str, workspace_id: int | None, limit: int
    ) -> Sequence[sa.Row]:
        """``(custom_game_id, mix_name, played_at, own_score, other_score)``, the newest recorded first."""
        seat = _seats(discipline, workspace_id).c
        return (
            await session.execute(
                sa.select(
                    seat.custom_game_id,
                    models.CustomGame.name.label("mix_name"),
                    seat.created_at.label("played_at"),
                    seat.own_score,
                    seat.other_score,
                )
                .join(models.CustomGame, models.CustomGame.id == seat.custom_game_id)
                .where(seat.player_id == player_id)
                .order_by(seat.confirmed_at.desc(), seat.encounter_id.desc())
                .limit(limit)
            )
        ).all()
