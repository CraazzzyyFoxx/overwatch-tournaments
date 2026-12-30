"""Player-level feature loaders shared by anomaly detectors."""

from __future__ import annotations

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.chrono import tournament_chrono_key
from shared.core.enums import LogStatsName
from shared.domain.analytics import PERFORMANCE_MODEL
from shared.repository.stats_queries import player_lines, stat_value
from shared.services.workspace_scope import workspace_filter

from .mvp_dominance import compute_mvp_dominance
from .roles import load_played_roles

__all__ = ("load_player_signal_profile",)


async def load_player_signal_profile(
    session: AsyncSession,
    tournament_id: int,
    *,
    history_depth: int = 5,
    workspace_id: int | None = None,
) -> pd.DataFrame:
    """Return current-tournament player rows plus recent personal histories.

    A ``*_history`` is the member's results in the earlier tournaments of the window in the same played role, one per
    tournament and oldest first, then the row's own current value.
    """
    base_query = (
        sa.select(
            models.AnalyticsPerformance.player_id.label("player_id"),
            models.AnalyticsPerformance.tournament_id.label("tournament_id"),
            models.AnalyticsPerformance.impact_score.label("impact_score"),
            models.AnalyticsPerformance.raw_value.label("raw_value"),
            models.AnalyticsPerformance.confidence.label("confidence"),
            models.AnalyticsPerformance.log_coverage.label("log_coverage"),
            models.AnalyticsPerformance.local_residual.label("local_residual"),
            models.AnalyticsPerformance.local_zscore.label("local_zscore"),
            models.AnalyticsPerformance.local_percentile.label("local_percentile"),
            models.AnalyticsPerformance.local_reference_n.label("local_reference_n"),
            models.Player.role.label("role"),
            models.Player.rank.label("rank"),
            models.WorkspaceMember.player_id.label("user_id"),
        )
        .join(models.Player, models.Player.id == models.AnalyticsPerformance.player_id)
        .join(
            models.WorkspaceMember,
            models.WorkspaceMember.id == models.Player.workspace_member_id,
        )
        .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
        .join(models.AnalyticsAlgorithm, models.AnalyticsAlgorithm.id == models.AnalyticsPerformance.algorithm_id)
        .where(
            models.AnalyticsPerformance.tournament_id == tournament_id,
            models.Tournament.discipline == "overwatch",
            models.AnalyticsAlgorithm.name == PERFORMANCE_MODEL.algorithm_name,
            *workspace_filter(workspace_id),
        )
        # A stable row order: without it the planner's join order (and so the profile's row order) follows the indexes.
        .order_by(models.AnalyticsPerformance.player_id)
    )
    base_df = pd.DataFrame((await session.execute(base_query)).mappings().all())
    if base_df.empty:
        return base_df

    # The window is the evaluated tournament plus the ``history_depth`` tournaments before it in the same scope, by
    # the chronology key of ``shared.core.chrono``: ids are global and not chronological. Like the id range it
    # replaces, it counts every tournament of the scope, hidden ones included.
    evaluated_key = (
        await session.execute(sa.select(*tournament_chrono_key()).where(models.Tournament.id == tournament_id))
    ).one()
    window_ids = (
        await session.scalars(
            sa.select(models.Tournament.id)
            .where(
                sa.tuple_(*tournament_chrono_key()) <= sa.tuple_(*evaluated_key),
                models.Tournament.discipline == "overwatch",
                *workspace_filter(workspace_id),
            )
            .order_by(*(c.desc() for c in tournament_chrono_key()))
            .limit(history_depth + 1)
        )
    ).all()
    # The role they played, not the one on the roster, is the cohort and the history key.
    played_roles = await load_played_roles(session, window_ids)

    def played_role(frame: pd.DataFrame) -> list[str | None]:
        return [played_roles.get(player, role) for player, role in zip(frame["player_id"], frame["role"], strict=True)]

    base_df["role"] = played_role(base_df)

    user_ids = [int(u) for u in base_df["user_id"].unique().tolist() if u is not None]
    lines = player_lines(discipline="overwatch")

    def average(stat: LogStatsName) -> sa.ColumnElement[float]:
        return sa.func.coalesce(
            sa.func.avg(stat_value(lines.c["values"], stat.value, discipline="overwatch")),
            0.0,
        )

    stats_query = (
        sa.select(
            lines.c.player_id.label("user_id"),
            average(LogStatsName.KD).label("kd"),
            average(LogStatsName.WeaponAccuracy).label("weapon_accuracy"),
            average(LogStatsName.FinalBlows).label("final_blows_p10"),
        )
        .where(
            lines.c.tournament_id == tournament_id,
            lines.c.player_id.in_(user_ids),
            lines.c.entity_id.is_(None),
        )
        .group_by(lines.c.player_id)
    )
    stats_df = pd.DataFrame((await session.execute(stats_query)).mappings().all())
    if not stats_df.empty:
        for col in ("kd", "weapon_accuracy", "final_blows_p10"):
            stats_df[col] = pd.to_numeric(stats_df[col], errors="coerce").astype(float)
        base_df = base_df.merge(stats_df, on="user_id", how="left")
    else:
        base_df["kd"] = 0.0
        base_df["weapon_accuracy"] = 0.0
        base_df["final_blows_p10"] = 0.0

    # Raw match-log MVP dominance (separate from result-adjusted impact):
    # catches a consistent scoreboard-topper that impact under-credits.
    dominance_df = await compute_mvp_dominance(session, tournament_id)
    if not dominance_df.empty:
        base_df = base_df.merge(dominance_df, on="player_id", how="left")
    else:
        base_df["mvp_dominance"] = float("nan")
        base_df["mvp_matches"] = 0

    history_query = (
        sa.select(
            models.AnalyticsPerformance.player_id.label("player_id"),
            models.WorkspaceMember.player_id.label("user_id"),
            models.Player.role.label("role"),
            models.AnalyticsPerformance.tournament_id.label("tournament_id"),
            models.AnalyticsPerformance.raw_value.label("raw_value"),
            models.AnalyticsPerformance.local_residual.label("local_residual"),
            models.AnalyticsPerformance.local_zscore.label("local_zscore"),
            models.AnalyticsPerformance.confidence.label("confidence"),
        )
        .select_from(models.AnalyticsPerformance)
        .join(models.Player, models.Player.id == models.AnalyticsPerformance.player_id)
        .join(
            models.WorkspaceMember,
            models.WorkspaceMember.id == models.Player.workspace_member_id,
        )
        .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
        .join(models.AnalyticsAlgorithm, models.AnalyticsAlgorithm.id == models.AnalyticsPerformance.algorithm_id)
        .where(
            models.Tournament.discipline == "overwatch",
            models.AnalyticsAlgorithm.name == PERFORMANCE_MODEL.algorithm_name,
            models.AnalyticsPerformance.tournament_id.in_(window_ids),
            # The current value is each slot's own: another slot of the member in this tournament is not its past.
            models.AnalyticsPerformance.tournament_id != tournament_id,
            models.WorkspaceMember.player_id.in_(user_ids),
            *workspace_filter(workspace_id),
        )
        .order_by(models.WorkspaceMember.player_id, *tournament_chrono_key(), models.AnalyticsPerformance.player_id)
    )
    history_df = pd.DataFrame((await session.execute(history_query)).mappings().all())
    keys = ("raw_value", "local_residual", "local_zscore")
    prior: dict[tuple[int, str], pd.DataFrame] = {}
    if not history_df.empty:
        history_df["role"] = played_role(history_df)
        # Two slots in one earlier tournament are one result there: the one over the most maps (highest precision).
        best = history_df.groupby(["user_id", "role", "tournament_id"])["confidence"].idxmax()
        for (uid, role), grp in history_df.loc[sorted(best)].groupby(["user_id", "role"]):
            prior[(int(uid), str(role))] = grp

    def _history(row: pd.Series, key: str) -> list[float]:
        earlier = prior.get((int(row["user_id"]), str(row["role"])))
        return [*([] if earlier is None else map(float, earlier[key])), float(row[key])]

    for key in keys:
        base_df[f"{key}_history"] = base_df.apply(lambda row, key=key: _history(row, key), axis=1)

    return base_df
