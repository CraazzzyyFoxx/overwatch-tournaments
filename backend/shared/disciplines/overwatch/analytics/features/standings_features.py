"""What is known about the teams of one field before it plays, as the win model reads it."""

from __future__ import annotations

import typing

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.services.workspace_scope import workspace_scope_filter

__all__ = ("field_features", "pair_features", "team_rank_stats")


async def team_rank_stats(
    session: AsyncSession,
    tournament_ids: typing.Sequence[int],
    *,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> pd.DataFrame:
    """``tournament_id, team_id, rank``: the mean rank of every roster without its substitutes, NaN when nobody is ranked.

    A team without such players drops out: there is nothing to rate it by.
    """
    query = (
        sa.select(models.Team.tournament_id, models.Team.id, sa.cast(sa.func.avg(models.Player.rank), sa.Float))
        .join(models.Tournament, models.Tournament.id == models.Team.tournament_id)
        .join(
            models.Player,
            sa.and_(models.Player.team_id == models.Team.id, models.Player.is_substitution.is_(False)),
        )
        .where(models.Team.tournament_id.in_(tournament_ids), *workspace_scope_filter(workspace_id, workspace_ids))
        .group_by(models.Team.id)
        .order_by(models.Team.id)
    )
    rows = (await session.execute(query)).all()
    return pd.DataFrame(rows, columns=["tournament_id", "team_id", "rank"]).astype({"rank": float})


def field_features(teams: pd.DataFrame) -> pd.DataFrame:
    """``team_id, rank, elo`` of one field on the win model's scale: hundreds of rank points and Elo, both minus the
    field's mean. A missing value counts as that mean."""
    values = pd.DataFrame({"rank": teams["rank"].astype(float) / 100.0, "elo": teams["elo"].astype(float)})
    return (values - values.mean()).fillna(0.0).assign(team_id=teams["team_id"])


def pair_features(pairs: pd.DataFrame, teams: pd.DataFrame) -> pd.DataFrame:
    """``pairs`` (``home_team_id, away_team_id``) of one field with both sides' :func:`field_features`."""
    features = field_features(teams).set_index("team_id")
    return pairs.assign(
        **{
            f"{side}_{name}": pairs[f"{side}_team_id"].map(features[name])
            for side in ("home", "away")
            for name in ("rank", "elo")
        }
    )
