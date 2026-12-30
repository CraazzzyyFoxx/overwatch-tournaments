"""The rows the low-rank estimate is computed from and fitted on."""

from __future__ import annotations

from collections.abc import Sequence

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.chrono import tournament_chrono_key
from shared.domain.analytics import PERFORMANCE_MODEL

__all__ = ("load_underrated_rows",)


async def load_underrated_rows(session: AsyncSession, tournament_ids: Sequence[int] | None = None) -> pd.DataFrame:
    """Ranked, non-substitute Overwatch roster rows with the team's maps and the strength; ``None``: every tournament
    that is not hidden.

    ``role`` is the roster's, not the played one: the rank belongs to it.
    """
    started_at, ended_at, _ = tournament_chrono_key()
    strength_algorithm = (
        sa.select(models.AnalyticsAlgorithm.id)
        .where(models.AnalyticsAlgorithm.name == PERFORMANCE_MODEL.algorithm_name)
        .scalar_subquery()
    )
    query = (
        sa.select(
            models.Player.id.label("player_id"),
            models.Player.tournament_id,
            models.Tournament.workspace_id,
            models.WorkspaceMember.player_id.label("user_id"),
            models.Player.role.label("role"),
            models.Player.rank,
            started_at.label("started_at"),
            ended_at.label("ended_at"),
            models.AnalyticsPlayer.wins,
            models.AnalyticsPlayer.losses,
            models.AnalyticsPlayer.shift_one,
            models.AnalyticsPerformance.raw_value.label("strength"),
            models.AnalyticsPerformance.confidence,
        )
        .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
        .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
        .join(models.AnalyticsPlayer, models.AnalyticsPlayer.player_id == models.Player.id)
        .outerjoin(
            models.AnalyticsPerformance,
            sa.and_(
                models.AnalyticsPerformance.player_id == models.Player.id,
                models.AnalyticsPerformance.algorithm_id == strength_algorithm,
            ),
        )
        .where(
            models.Tournament.discipline == "overwatch",
            models.Player.is_substitution.is_(False),
            models.Player.role.is_not(None),
            models.Player.rank.is_not(None),
            models.Tournament.is_hidden.is_(False)
            if tournament_ids is None
            else models.Tournament.id.in_(tournament_ids),
        )
        .order_by(*tournament_chrono_key(), models.Player.id)
    )
    rows = pd.DataFrame((await session.execute(query)).mappings().all())
    # A tournament without a single log or a single earlier rank would leave columns of None.
    return rows if rows.empty else rows.astype({"strength": float, "confidence": float, "shift_one": float})
