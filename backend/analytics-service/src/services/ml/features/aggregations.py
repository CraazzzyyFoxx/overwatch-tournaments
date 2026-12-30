"""The per-(player, tournament) feature frame, built by the module of the named ``discipline`` and cached under it."""

from __future__ import annotations

import typing

import pandas as pd
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.analytics_exports import analytics_exports

from .cache import get_or_build_dataframe, scope_cache_params

__all__ = ("build_tournament_feature_frame",)


async def build_tournament_feature_frame(
    session: AsyncSession,
    tournament_id: int,
    *,
    discipline: str,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> pd.DataFrame:
    params = {
        "tournament_id": int(tournament_id),
        **scope_cache_params(workspace_id=workspace_id, workspace_ids=workspace_ids),
    }

    async def _build() -> pd.DataFrame:
        return await analytics_exports(discipline).extract_tournament_features(
            session,
            [tournament_id],
            workspace_id=workspace_id,
            workspace_ids=workspace_ids,
        )

    return await get_or_build_dataframe("tournament_feature_frame", params, _build, discipline=discipline)
