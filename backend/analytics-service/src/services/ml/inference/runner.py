"""Inference runner — populates v2 ``analytics.*`` tables for one tournament.

The model writers follow one pattern: load active artifact → build feature
frame → predict → upsert. Player strength is computed from the maps themselves
and needs no artifact.
"""

from __future__ import annotations

import asyncio
import logging
import typing
from datetime import date

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.division_grid import DEFAULT_GRID, canonical_division_number
from shared.domain.analytics import ShiftModel, StandingsModel
from shared.repository import EncounterResultAuditRepository, TournamentRecalculationStateRepository
from shared.services.workspace_scope import get_division_grid, get_tournament_workspace_id
from src.core.analytics_exports import tournament_module

from ..features.shift_features import build_shift_feature_frame
from ..features.standings_features import build_forecast_frame, build_team_priors
from ..models.base import load_artifact_or_none
from ..training.registry import registry_service
from ..training.splits import first_day
from .player_anomaly_runner import run_player_anomalies_for_tournament

logger = logging.getLogger(__name__)

_audits = EncounterResultAuditRepository()
_recalculations = TournamentRecalculationStateRepository()

__all__ = (
    "run_performance_for_tournament",
    "run_player_anomalies_for_tournament",
    "run_shift_for_tournament",
    "run_standings_for_tournament",
    "run_for_tournament",
)


async def _algorithm_id(session: AsyncSession, name: str) -> int | None:
    return await session.scalar(sa.select(models.AnalyticsAlgorithm.id).where(models.AnalyticsAlgorithm.name == name))


def _count(value: typing.Any) -> float:
    """A row's evidence figure, 0 when the frame has none: a flex player without a rated role reads NaN, and NaN is
    truthy, so ``value or 0`` would pass it through."""
    return float(value) if pd.notna(value) else 0.0


async def run_performance_for_tournament(
    session: AsyncSession,
    tournament_id: int,
    *,
    workspace_id: int | None = None,
) -> int:
    """Compute every player's strength in one tournament and upsert it into ``analytics.performance``.

    The rows keep the ``Performance ML v2`` algorithm: its name is a storage key. No artifact is involved.

    Returns the number of rows written. The tournament's stored rows are replaced even by an empty result: a row nobody
    replaces would go on being shown, and judged by the flags, as this tournament's strength. A ``workspace_id`` that is
    not the tournament's own writes and clears nothing.
    """
    owned = await tournament_module(session, tournament_id)
    if owned is None:
        logger.info("Tournament %d has no analytics module; no strength to compute", tournament_id)
        return 0
    _, exports = owned
    if workspace_id is not None and workspace_id != await get_tournament_workspace_id(session, tournament_id):
        logger.warning(
            "Tournament %d is not in workspace %d; its strength is left as it is", tournament_id, workspace_id
        )
        return 0
    # Read directly, not through the feature cache: a frame cached before an impact backfill holds the old points.
    maps = await exports.extract_match_features(session, [tournament_id], workspace_id=workspace_id)
    per_player = exports.player_strength(maps, await exports.load_played_roles(session, [tournament_id]))
    algorithm_id = (await registry_service.ensure_algorithm(session, exports.MODELS["performance"].algorithm_name)).id
    stored = sa.delete(models.AnalyticsPerformance).where(
        models.AnalyticsPerformance.tournament_id == tournament_id,
        models.AnalyticsPerformance.algorithm_id == algorithm_id,
    )
    if per_player.empty:
        logger.info("No scored maps for tournament_id=%d; clearing its stored strength", tournament_id)
        await session.execute(stored)
        await session.commit()
        return 0
    per_player["impact_score"] = exports.impact_score_within_role(per_player)
    # Canonical OW division per player so the local-performance cohort bands are
    # comparable across workspaces; an unranked player has none (role-wide cohort).
    source_grid = await get_division_grid(session, workspace_id, tournament_id=tournament_id)
    per_player["division"] = per_player["rank"].map(
        lambda rank: None if pd.isna(rank) else canonical_division_number(source_grid, int(rank), DEFAULT_GRID)
    )
    per_player = exports.attach_local_performance(per_player)
    # Small (tournament, role) cohorts get a smooth normal-CDF impact score
    # instead of a coarse, unstable empirical percentile.
    per_player = exports.stabilize_small_cohort_impact(per_player)

    await session.execute(stored)
    insert_rows = [
        {
            "tournament_id": int(row["tournament_id"]),
            "player_id": int(row["player_id"]),
            "algorithm_id": algorithm_id,
            "impact_score": float(row["impact_score"]) if pd.notna(row["impact_score"]) else 0.0,
            "raw_value": float(row["raw_value"]) if pd.notna(row["raw_value"]) else 0.0,
            "confidence": float(row["confidence"]) if pd.notna(row["confidence"]) else 0.0,
            "log_coverage": float(row["log_coverage"]) if pd.notna(row["log_coverage"]) else 0.0,
            "local_mean": float(row["local_mean"]) if pd.notna(row["local_mean"]) else 0.0,
            "local_std": float(row["local_std"]) if pd.notna(row["local_std"]) else 1.0,
            "local_residual": float(row["local_residual"]) if pd.notna(row["local_residual"]) else 0.0,
            "local_zscore": float(row["local_zscore"]) if pd.notna(row["local_zscore"]) else 0.0,
            "local_percentile": float(row["local_percentile"]) if pd.notna(row["local_percentile"]) else 50.0,
            "local_reference_n": int(row["local_reference_n"]) if pd.notna(row["local_reference_n"]) else 0,
            "local_band_min_div": int(row["local_band_min_div"]) if pd.notna(row["local_band_min_div"]) else None,
            "local_band_max_div": int(row["local_band_max_div"]) if pd.notna(row["local_band_max_div"]) else None,
            "contributions": row["contributions"],
            "base_value": None,
        }
        for _, row in per_player.iterrows()
    ]
    if insert_rows:
        await session.execute(sa.insert(models.AnalyticsPerformance), insert_rows)

    await session.commit()
    return len(insert_rows)


async def run_shift_for_tournament(
    session: AsyncSession,
    tournament_id: int,
    *,
    workspace_id: int | None = None,
) -> int:
    """Compute Shift v2 for one tournament and upsert into ``analytics.shifts``.

    Writes under the ``"OpenSkill + ML"`` algorithm row, leaving v1 shifts
    untouched. Returns the number of player rows written.
    """
    owned = await tournament_module(session, tournament_id)
    if owned is None:
        logger.info("Tournament %d has no analytics module; no Shift v2 to compute", tournament_id)
        return 0
    discipline, exports = owned
    declaration = exports.MODELS["shift"]
    algorithm_id = await _algorithm_id(session, declaration.algorithm_name)
    if algorithm_id is None:
        logger.warning("No %s algorithm row; run training first", declaration.algorithm_name)
        return 0

    artifact = await registry_service.load_active_artifact(
        session,
        discipline=discipline,
        algorithm_id=algorithm_id,
        model_kind=declaration.model_kind,
        model_version=declaration.model_version,
        role_id=None,
    )
    if artifact is None:
        logger.warning("No active Shift v2 artifact; run training first")
        return 0

    model: ShiftModel | None = load_artifact_or_none(artifact.storage_uri)
    if model is None:
        logger.warning("Missing shift v2 artifact file at %s", artifact.storage_uri)
        return 0

    feature_frame = await build_shift_feature_frame(
        session, [tournament_id], discipline=discipline, workspace_id=workspace_id
    )
    if feature_frame.empty:
        return 0

    preds = model.predict_with_uncertainty(feature_frame)
    feature_frame = feature_frame.assign(**preds)

    await session.execute(
        sa.delete(models.AnalyticsShift).where(
            models.AnalyticsShift.tournament_id == tournament_id,
            models.AnalyticsShift.algorithm_id == algorithm_id,
        )
    )
    insert_rows = [
        {
            "tournament_id": int(row["tournament_id"]),
            "algorithm_id": algorithm_id,
            "player_id": int(row["player_id"]),
            "shift": float(row["shift_v2"]) if pd.notna(row["shift_v2"]) else 0.0,
            "shift_sd": float(row["shift_sd"]) if pd.notna(row["shift_sd"]) else None,
            "effective_evidence": _count(row.get("match_count")),
            "sample_tournaments": int(_count(row.get("tournaments_played"))),
            "sample_matches": int(_count(row.get("match_count"))),
            "log_coverage": _count(row.get("log_coverage")),
        }
        for _, row in feature_frame.iterrows()
        if pd.notna(row.get("player_id"))
    ]
    if insert_rows:
        await session.execute(sa.insert(models.AnalyticsShift), insert_rows)
    await session.commit()
    return len(insert_rows)


def _build_matchups(feature_frame: pd.DataFrame, p_home) -> pd.DataFrame:
    """Pair ``(home_team_id, away_team_id, p_home_wins)`` for the simulation.

    Rows without both team ids are dropped — *after* aligning ``p_home``
    positionally so the surviving probabilities stay tied to their rows. pandas
    reads a NULL id as NaN, which turns the id column into ``float64`` and makes
    ``.astype(int)`` raise ``IntCastingNaNError``; such a row describes no
    matchup anyway.
    """
    paired = feature_frame.assign(p_home_wins=p_home).dropna(subset=["home_team_id", "away_team_id"])
    return pd.DataFrame(
        {
            "home_team_id": paired["home_team_id"].astype(int).to_numpy(),
            "away_team_id": paired["away_team_id"].astype(int).to_numpy(),
            "p_home_wins": paired["p_home_wins"].to_numpy(),
        }
    )


async def _predates(session: AsyncSession, artifact: models.MLModelArtifact, tournament_id: int) -> bool:
    """Whether everything the model was fitted on was over before the tournament started."""
    trained_through = (artifact.metrics or {}).get("trained_through")
    return trained_through is not None and date.fromisoformat(trained_through) < await first_day(session, tournament_id)


async def run_standings_for_tournament(
    session: AsyncSession,
    tournament_id: int,
    *,
    workspace_id: int | None = None,
    n_iter: int = 5000,
    refreeze: bool = False,
) -> int:
    """Forecast the places before the tournament, with the strengths the live odds start from.

    The first confirmed result freezes the forecast for good, taken back or not: over- and underperformance is measured
    against it, so a retrained model or an edited rank must not move it. From then on nothing is written and 0 returned,
    not even where no forecast exists, unless ``refreeze`` (the CLI and the backtest) asks for it.

    Writes only ``analytics.standings_distribution``; the read API derives the
    scalar ``predicted_place`` from ``round(mean_position)`` on demand.
    Returns the number of team rows persisted.

    The simulated schedule is a **virtual double round robin** over the
    registered teams, never the tournament's own encounters — see
    :func:`build_forecast_frame` for why feeding the realised bracket
    back in makes ``predicted_place`` a restatement of the result rather than a
    forecast of it.
    """
    owned = await tournament_module(session, tournament_id)
    if owned is None:
        logger.info("Tournament %d has no analytics module; no Standings v2 to compute", tournament_id)
        return 0
    discipline, exports = owned
    declaration = exports.MODELS["standings"]
    algorithm_id = await _algorithm_id(session, declaration.algorithm_name)
    if algorithm_id is None:
        logger.warning("No %s algorithm row; run training first", declaration.algorithm_name)
        return 0
    if not refreeze and await _audits.ever_confirmed(session, tournament_id):
        return 0
    artifact = await registry_service.load_active_artifact(
        session,
        discipline=discipline,
        algorithm_id=algorithm_id,
        model_kind=declaration.model_kind,
        model_version=declaration.model_version,
        role_id=None,
    )
    if artifact is None:
        logger.warning("No active Standings v2 artifact; run training first")
        return 0
    if not await _predates(session, artifact, tournament_id):
        logger.warning(
            "The active Standings v2 artifact knows results from after tournament %d started; train with it as the cutoff",
            tournament_id,
        )
        return 0
    model: StandingsModel | None = load_artifact_or_none(artifact.storage_uri)
    if model is None:
        logger.warning("Missing standings v2 artifact at %s", artifact.storage_uri)
        return 0

    generation = await _recalculations.requested(session, tournament_id)
    priors = await build_team_priors(session, tournament_id, discipline=discipline, workspace_id=workspace_id)
    strengths = dict(zip(priors["team_id"], model.prior(priors), strict=True))
    forecast_frame = build_forecast_frame(priors, discipline=discipline)
    if forecast_frame.empty:
        logger.info("Fewer than two rateable rosters for tournament_id=%d; nothing to simulate", tournament_id)
        return 0
    matchups = _build_matchups(forecast_frame, model.predict_proba(forecast_frame))
    if matchups.empty:
        return 0
    teams = sorted({int(t) for t in matchups["home_team_id"].tolist() + matchups["away_team_id"].tolist()})
    # CPU, quadratic in teams: no read transaction idles across it (pgBouncer, 60 s).
    await session.commit()
    # In a thread: the live odds run this beside everything else on the worker's loop.
    distribution = await asyncio.to_thread(exports.simulate_standings, matchups, teams, n_iter=n_iter)
    if distribution.empty:
        return 0

    # Again, with every writer waiting: a result may have been confirmed during the simulation, or a rank edited that a
    # newer run has already stored the strengths of.
    moved = await _recalculations.requested(session, tournament_id, lock=True) != generation
    if moved or (not refreeze and await _audits.ever_confirmed(session, tournament_id)):
        logger.warning("Tournament %d changed during its forecast; nothing is stored", tournament_id)
        await session.commit()
        return 0
    # Idempotent upsert: distribution table.
    await session.execute(
        sa.delete(models.AnalyticsStandingsDistribution).where(
            models.AnalyticsStandingsDistribution.tournament_id == tournament_id,
            models.AnalyticsStandingsDistribution.algorithm_id == algorithm_id,
        )
    )
    rows = [
        {
            "tournament_id": tournament_id,
            "team_id": int(r["team_id"]),
            "algorithm_id": algorithm_id,
            "mean_position": float(r["mean_position"]),
            "median_position": float(r["median_position"]),
            "p10_position": float(r["p10_position"]),
            "p90_position": float(r["p90_position"]),
            "prob_top1": float(r["prob_top1"]),
            "prob_top3": float(r["prob_top3"]),
            "prob_top8": float(r["prob_top8"]),
            "position_histogram": r["position_histogram"],
            "strength": float(strengths[int(r["team_id"])]),
            "strength_sd": model.spread,
        }
        for _, r in distribution.iterrows()
    ]
    await session.execute(sa.insert(models.AnalyticsStandingsDistribution), rows)

    await session.commit()
    return len(rows)


async def run_for_tournament(
    session: AsyncSession,
    tournament_id: int,
    *,
    workspace_id: int | None = None,
    model_kinds: typing.Sequence[str] | None = None,
    refreeze: bool = False,
) -> dict[str, int]:
    """Dispatch every available v2 model of the tournament's discipline.

    ``refreeze`` rewrites the stored forecast of a tournament that has begun (:func:`run_standings_for_tournament`).

    Returns ``{kind: rows_written}``. A tournament whose discipline declares no analytics module (or that does not
    exist) gets an empty summary and nothing is read, written or cleared.
    """
    owned = await tournament_module(session, tournament_id)
    if owned is None:
        logger.info("Tournament %d has no analytics module; nothing to infer", tournament_id)
        return {}
    kinds = set(model_kinds or owned[1].INFERENCE_KINDS)
    # Scope to the tournament's own workspace when not given one. The CLI
    # (``ml.cli infer/backfill``) defaults to ``None``; without this it would
    # build feature cohorts and pick the division grid globally (all
    # workspaces) and diverge from the RPC recalculate job, which always passes
    # ``job.workspace_id``. A tournament belongs to exactly one workspace.
    if workspace_id is None:
        workspace_id = await get_tournament_workspace_id(session, tournament_id)
    summary: dict[str, int] = {}
    if "performance" in kinds:
        summary["performance"] = await run_performance_for_tournament(session, tournament_id, workspace_id=workspace_id)
    if "player_anomalies" in kinds or "match_quality" in kinds:
        summary["player_anomalies"] = await run_player_anomalies_for_tournament(
            session,
            tournament_id,
            workspace_id=workspace_id,
        )
    if "shift" in kinds:
        summary["shift"] = await run_shift_for_tournament(session, tournament_id, workspace_id=workspace_id)
    if "standings" in kinds:
        summary["standings"] = await run_standings_for_tournament(
            session, tournament_id, workspace_id=workspace_id, refreeze=refreeze
        )
    if "match_quality" in kinds:
        # Lazy import to avoid pulling ruptures unless used.
        from .match_quality_runner import run_match_quality_for_tournament

        summary["match_quality"] = await run_match_quality_for_tournament(
            session, tournament_id, workspace_id=workspace_id
        )
    return summary
