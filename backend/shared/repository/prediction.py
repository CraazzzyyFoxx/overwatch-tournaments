"""Data access for podium predictions (``tournament.prediction``)."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.repository.base import BaseRepository

__all__ = ("PredictionRepository",)


class PredictionRepository(BaseRepository[models.Prediction]):
    def __init__(self) -> None:
        super().__init__(models.Prediction)

    async def lock(self, session: AsyncSession, *, tournament_id: int, auth_user_id: int) -> None:
        """Taken first in a save's transaction. Two saves of one account wait for each other on the advisory lock:
        rows they both insert would violate the unique keys, and there may be no row to lock yet. The tournament and
        account rows come before the prediction rows, the order a tournament delete and an account merge lock them in.
        """
        await session.execute(
            sa.select(sa.func.pg_advisory_xact_lock(sa.func.hashtext(f"prediction:{tournament_id}:{auth_user_id}")))
        )
        for parent, parent_id in ((models.Tournament, tournament_id), (models.AuthUser, auth_user_id)):
            await session.execute(
                sa.select(parent.id).where(parent.id == parent_id).with_for_update(read=True, key_share=True)
            )

    async def replace(
        self,
        session: AsyncSession,
        *,
        tournament_id: int,
        auth_user_id: int,
        round_number: int,
        team_ids: Sequence[int],
    ) -> None:
        """Replace the account's whole prediction of ``round_number``, under ``lock``; ``team_ids`` in place order."""
        await session.execute(
            sa.delete(models.Prediction).where(
                models.Prediction.tournament_id == tournament_id,
                models.Prediction.auth_user_id == auth_user_id,
                models.Prediction.round == round_number,
            )
        )
        session.add_all(
            models.Prediction(
                tournament_id=tournament_id, auth_user_id=auth_user_id, round=round_number, place=place, team_id=team_id
            )
            for place, team_id in enumerate(team_ids, start=1)
        )
        await session.flush()
