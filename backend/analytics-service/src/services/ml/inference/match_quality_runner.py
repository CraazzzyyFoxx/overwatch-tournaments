"""Match Quality v1 inference writer.

Match Quality is an encounter-level score. Player anomalies live in
``analytics.player_anomaly`` and are joined on read.
"""

from __future__ import annotations

import logging

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.disciplines.analytics import AnalyticsExports
from shared.domain.analytics import StandingsModel
from shared.repository.stats_queries import match_context, team_scores
from src.core.analytics_exports import tournament_module

from ..features.standings_features import build_team_priors
from ..models.base import load_artifact_or_none
from ..training.registry import registry_service

logger = logging.getLogger(__name__)

__all__ = ("run_match_quality_for_tournament",)


async def _match_scores(session: AsyncSession, tournament_id: int, *, discipline: str) -> pd.DataFrame:
    """Return observed ``(encounter_id, home_score, away_score)`` per native match of ``discipline``."""
    matches = match_context(discipline=discipline)
    home = team_scores(discipline=discipline, stat_code="score")
    away = team_scores(discipline=discipline, stat_code="score")
    query = (
        sa.select(
            matches.c.encounter_id.label("encounter_id"),
            sa.cast(home.c.value, sa.Integer).label("home_score"),
            sa.cast(away.c.value, sa.Integer).label("away_score"),
        )
        .select_from(matches)
        .join(home, sa.and_(home.c.match_id == matches.c.id, home.c.source_position == 1))
        .join(away, sa.and_(away.c.match_id == matches.c.id, away.c.source_position == 2))
        .where(matches.c.tournament_id == tournament_id)
        .order_by(matches.c.encounter_id, matches.c.id)
    )
    result = await session.execute(query)
    return pd.DataFrame(result.mappings().all())


async def _standings_model(
    session: AsyncSession, *, discipline: str, exports: AnalyticsExports
) -> StandingsModel | None:
    """The discipline's active win model, or ``None`` when no usable artifact exists.

    Predictability ("how expected was the result") and skill balance then stay neutral instead of failing the pass.
    """
    declaration = exports.MODELS["standings"]
    algorithm_id = await session.scalar(
        sa.select(models.AnalyticsAlgorithm.id).where(models.AnalyticsAlgorithm.name == declaration.algorithm_name)
    )
    if algorithm_id is None:
        return None
    artifact = await registry_service.load_active_artifact(
        session,
        discipline=discipline,
        algorithm_id=algorithm_id,
        model_kind=declaration.model_kind,
        model_version=declaration.model_version,
        role_id=None,
    )
    if artifact is None:
        return None
    model: StandingsModel | None = load_artifact_or_none(artifact.storage_uri)
    if model is None:
        logger.warning("Missing standings v2 artifact at %s; match quality stays neutral", artifact.storage_uri)
    return model


async def _with_expectations(
    session: AsyncSession,
    encounters: pd.DataFrame,
    tournament_id: int,
    *,
    discipline: str,
    workspace_id: int | None,
    exports: AnalyticsExports,
) -> pd.DataFrame:
    """``encounters`` with ``p_home_wins`` and both sides' strength, all from before the tournament."""
    model = await _standings_model(session, discipline=discipline, exports=exports)
    if model is None:
        return encounters
    teams = await build_team_priors(session, tournament_id, discipline=discipline, workspace_id=workspace_id)
    strengths = pd.Series(model.prior(teams), index=teams["team_id"])
    return encounters.assign(
        p_home_wins=model.predict_proba(exports.pair_features(encounters, teams)),
        home_strength=encounters["home_team_id"].map(strengths),
        away_strength=encounters["away_team_id"].map(strengths),
    )


async def run_match_quality_for_tournament(
    session: AsyncSession,
    tournament_id: int,
    *,
    workspace_id: int | None = None,
) -> int:
    """Compute Match Quality rows for one tournament.

    A tournament whose discipline declares no analytics module is left as it is: nothing is computed and no existing
    row is cleared.
    """
    owned = await tournament_module(session, tournament_id)
    if owned is None:
        logger.info("Tournament %d has no analytics module; no Match Quality to compute", tournament_id)
        return 0
    discipline, exports = owned
    algorithm = await registry_service.ensure_algorithm(session, exports.MODELS["match_quality"].algorithm_name)

    encounters = await exports.extract_encounter_features(session, [tournament_id], workspace_id=workspace_id)
    if encounters.empty:
        logger.info(
            "No encounters for tournament_id=%d (workspace_id=%s); nothing to score",
            tournament_id,
            workspace_id,
        )
        return 0

    quality = exports.compute_match_quality(
        await _with_expectations(
            session,
            encounters,
            tournament_id,
            discipline=discipline,
            workspace_id=workspace_id,
            exports=exports,
        ),
        await _match_scores(session, tournament_id, discipline=discipline),
    )
    if quality.empty:
        return 0

    rows = [
        {
            "encounter_id": int(row["encounter_id"]),
            "algorithm_id": algorithm.id,
            "competitiveness": float(row["competitiveness"]),
            "predictability": float(row["predictability"]),
            "skill_balance": float(row["skill_balance"]),
            "quality_score": float(row["quality_score"]),
        }
        for _, row in quality.iterrows()
    ]

    # Idempotent upsert: clear every row for THIS tournament's encounters under
    # this algorithm before re-inserting. Scoping the delete by the tournament's
    # encounters (not by the ``encounters`` frame's ids) keeps it correct even
    # when the scored set (``quality``) and the standings frame diverge — a
    # mismatch otherwise leaves stale rows and a re-run hits
    # ``uq_analytics_match_quality (encounter_id, algorithm_id)``.
    await session.execute(
        sa.delete(models.AnalyticsMatchQuality).where(
            models.AnalyticsMatchQuality.algorithm_id == algorithm.id,
            models.AnalyticsMatchQuality.encounter_id.in_(
                sa.select(models.Encounter.id).where(models.Encounter.tournament_id == tournament_id)
            ),
        )
    )
    if rows:
        await session.execute(sa.insert(models.AnalyticsMatchQuality), rows)
    await session.commit()
    return len(rows)
