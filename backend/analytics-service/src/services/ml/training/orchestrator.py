"""High-level training entry point.

Builds the feature frames once (native observation queries, OpenSkill and Elo
replays), then dispatches per-model trainers.
Each artifact is serialised under ``ANALYTICS_MODELS_DIR`` and registered in
``analytics.ml_model_artifact`` with ``is_active=True``.
"""

from __future__ import annotations

import logging
import typing
from dataclasses import dataclass

import pandas as pd
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core.chrono import chrono_days
from shared.disciplines.analytics import AnalyticsExports
from shared.domain.analytics import (
    TRAINED_KINDS,
    ShiftTrainingResult,
    StandingsTrainingResult,
    require_trained_kinds,
)
from src.core.analytics_exports import analytics_exports, tournament_discipline
from src.core.config import settings

from .. import FEATURE_VERSION
from ..features.shift_features import build_shift_feature_frame
from ..features.standings_features import build_series_frame
from ..models.base import artifact_path, save_artifact
from .registry import registry_service
from .splits import TimeSeriesSplit, first_day, tournaments_up_to

logger = logging.getLogger(__name__)

__all__ = (
    "ShiftTrainingOutcome",
    "train_shift_v2_for_cutoff",
    "train_all_models",
)


# Shift v2 supervises its blend weights on the realised division move.
SHIFT_LABEL_COLUMNS = ("current_div", "next_tournament_div")

# The win model is fitted on this many latest tournaments: what older ones say about ranks no longer holds.
WIN_MODEL_TOURNAMENTS = 30


async def _scope(session: AsyncSession, cutoff_tournament_id: int) -> tuple[str, AnalyticsExports]:
    """The cutoff tournament's discipline and that discipline's analytics module.

    The tournament owns the request: its discipline picks the module, an unknown cutoff is an error, and a discipline
    that declares no module raises ``UnsupportedAnalytics`` before anything is read, written or charged.
    """
    discipline = await tournament_discipline(session, cutoff_tournament_id)
    if discipline is None:
        raise LookupError(f"cutoff tournament {cutoff_tournament_id} not found")
    return discipline, analytics_exports(discipline)


@dataclass
class ShiftTrainingOutcome:
    algorithm_id: int
    artifact_id: int
    metrics: dict[str, float]


@dataclass
class StandingsTrainingOutcome:
    algorithm_id: int
    artifact_id: int
    metrics: dict[str, typing.Any]


def _count_labelled_shift_rows(df: pd.DataFrame) -> int:
    """Return the number of shift rows that can supervise the blend weights.

    The blend is fit against the realised division move, so a labelled row needs
    both ``current_div`` and ``next_tournament_div`` — see ``shift_v2.train_shift_v2``.
    """
    if df.empty or any(c not in df.columns for c in SHIFT_LABEL_COLUMNS):
        return 0
    return int(df.dropna(subset=list(SHIFT_LABEL_COLUMNS)).shape[0])


def _prepare_shift_training_frames(
    train_df: pd.DataFrame,
    val_df: pd.DataFrame,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Avoid spending the only labelled shift rows on validation.

    Realised-move labels need a known next tournament, so shallow histories often
    make the latest pre-cutoff tournament the only supervised one. Validation is
    optional; training data is not.
    """
    if _count_labelled_shift_rows(train_df) > 0:
        return train_df, val_df
    if _count_labelled_shift_rows(val_df) == 0:
        return train_df, val_df

    logger.info(
        "Shift v2 validation holdout contains the only labelled rows; reusing it for training without validation"
    )
    return val_df, pd.DataFrame()


async def train_all_models(
    session: AsyncSession,
    cutoff_tournament_id: int,
    *,
    model_kinds: typing.Sequence[str] | None = None,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> dict[str, typing.Any]:
    """Train every configured model kind for ``cutoff_tournament_id``.

    The cutoff's discipline chooses the module; one that declares none raises ``UnsupportedAnalytics`` before any
    read or write. ``model_kinds`` defaults to every trained kind; naming another one is a ``ValueError``.
    Returns a summary dict ``{kind: <outcomes>}`` for the CLI to render. The session is committed before every fit, so
    the artifacts registered before a failure stay committed.
    """
    kinds = set(model_kinds or TRAINED_KINDS)
    require_trained_kinds(kinds)
    await _scope(session, cutoff_tournament_id)
    summary: dict[str, typing.Any] = {}

    if "shift" in kinds:
        outcome = await train_shift_v2_for_cutoff(
            session,
            cutoff_tournament_id,
            workspace_id=workspace_id,
            workspace_ids=workspace_ids,
        )
        summary["shift"] = [outcome.__dict__] if outcome else []
    if "standings" in kinds:
        outcome_s = await train_standings_v2_for_cutoff(
            session,
            cutoff_tournament_id,
            workspace_id=workspace_id,
            workspace_ids=workspace_ids,
        )
        summary["standings"] = [outcome_s.__dict__] if outcome_s else []
    return summary


async def train_standings_v2_for_cutoff(
    session: AsyncSession,
    cutoff_tournament_id: int,
    *,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> StandingsTrainingOutcome | None:
    """Fit the win model behind Standings v2 on the latest tournaments that were over before the cutoff started.

    ``trained_through`` in the metrics is the last day of the ones it was fitted on: a tournament that started on that
    day or earlier is not forecast with it (:func:`run_standings_for_tournament`).
    """
    discipline, exports = await _scope(session, cutoff_tournament_id)
    declaration = exports.MODELS["standings"]
    algorithm = await registry_service.ensure_algorithm(session, declaration.algorithm_name)
    tournaments = await tournaments_up_to(
        session,
        cutoff_tournament_id,
        discipline=discipline,
        workspace_id=workspace_id,
        workspace_ids=workspace_ids,
    )
    if not tournaments:
        return None

    days = {t.id: chrono_days(t) for t in tournaments}
    started = await first_day(session, cutoff_tournament_id)
    over = [t for t in tournaments if t.is_finished and (last := days[t.id][1]) is not None and last < started]
    split = TimeSeriesSplit.from_ids(over, test_id=cutoff_tournament_id)
    train_ids = (split.train_ids or tuple(t.id for t in over))[-WIN_MODEL_TOURNAMENTS:]
    val_ids = (split.val_id,) if split.val_id is not None else ()

    series = await build_series_frame(session, [*train_ids, *val_ids], discipline=discipline)
    if series.empty:
        logger.warning("Empty standings training frame")
        return None
    train_df = series[series["tournament_id"].isin(train_ids)]
    val_df = series[series["tournament_id"].isin(val_ids)]

    # A fit can run for minutes: end the frame reads' transaction first, or pgBouncer's idle-in-transaction timeout kills
    # the connection under it.
    await session.commit()
    try:
        result: StandingsTrainingResult = exports.train_win_model(train_df, val_df=val_df)
    except ValueError as exc:
        logger.warning("Standings v2 training skipped: %s", exc)
        return None

    trained_through = max(last for tournament_id in train_ids if (last := days[tournament_id][1]) is not None)
    metrics = {**result.metrics, "trained_through": trained_through.isoformat()}
    path = artifact_path(algorithm.id, declaration.model_version, "standings.joblib")
    storage_uri = save_artifact(result.model, path)
    artifact = await registry_service.register_artifact(
        session,
        discipline=discipline,
        algorithm_id=algorithm.id,
        model_kind=declaration.model_kind,
        role_id=None,
        version=declaration.model_version,
        storage_uri=storage_uri,
        feature_version=FEATURE_VERSION,
        training_cutoff_tournament_id=cutoff_tournament_id,
        metrics=metrics,
        feature_importance=result.feature_importance,
        activate=True,
    )
    return StandingsTrainingOutcome(algorithm_id=algorithm.id, artifact_id=artifact.id, metrics=metrics)


async def train_shift_v2_for_cutoff(
    session: AsyncSession,
    cutoff_tournament_id: int,
    *,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> ShiftTrainingOutcome | None:
    """Train Shift v2 residual model using all tournaments up to cutoff."""
    discipline, exports = await _scope(session, cutoff_tournament_id)
    declaration = exports.MODELS["shift"]
    algorithm = await registry_service.ensure_algorithm(session, declaration.algorithm_name)
    tournaments = await tournaments_up_to(
        session,
        cutoff_tournament_id,
        discipline=discipline,
        workspace_id=workspace_id,
        workspace_ids=workspace_ids,
    )
    if not tournaments:
        return None

    all_ids = [t.id for t in tournaments]
    split = TimeSeriesSplit.from_ids(tournaments, test_id=cutoff_tournament_id)
    train_ids = split.train_ids or tuple(all_ids[:-1])
    val_ids = (split.val_id,) if split.val_id is not None else ()

    logger.info(
        "Shift v2 training: cutoff=%d, train=%d tournaments",
        cutoff_tournament_id,
        len(train_ids),
    )

    train_df = await build_shift_feature_frame(
        session,
        train_ids,
        discipline=discipline,
        history_through_tournament_id=cutoff_tournament_id,
        workspace_id=workspace_id,
        workspace_ids=workspace_ids,
    )
    val_df = (
        await build_shift_feature_frame(
            session,
            val_ids,
            discipline=discipline,
            history_through_tournament_id=cutoff_tournament_id,
            workspace_id=workspace_id,
            workspace_ids=workspace_ids,
        )
        if val_ids
        else pd.DataFrame()
    )
    train_df, val_df = _prepare_shift_training_frames(train_df, val_df)
    if train_df.empty:
        logger.warning("Empty shift training frame")
        return None

    await session.commit()  # no transaction held across the fit (see train_standings_v2_for_cutoff)
    try:
        result: ShiftTrainingResult = exports.train_shift_v2(
            train_df,
            val_df=val_df if not val_df.empty else None,
            w_team=settings.shift_w_team,
            w_os=settings.shift_w_os,
            indiv_scale_top=settings.shift_indiv_scale_top,
            indiv_scale_bottom=settings.shift_indiv_scale_bottom,
            indiv_clamp_top=settings.shift_indiv_clamp_top,
            indiv_clamp_bottom=settings.shift_indiv_clamp_bottom,
            dominance_gain=settings.shift_dominance_gain,
            dominance_cap=settings.shift_dominance_cap,
            placement_floor=settings.shift_placement_floor,
            clamp_top_grid_ref=settings.shift_clamp_top_grid_ref,
        )
    except ValueError as exc:
        logger.warning("Shift v2 training skipped: %s", exc)
        return None

    path = artifact_path(algorithm.id, declaration.model_version, "shift.joblib")
    storage_uri = save_artifact(result.model, path)
    artifact = await registry_service.register_artifact(
        session,
        discipline=discipline,
        algorithm_id=algorithm.id,
        model_kind=declaration.model_kind,
        role_id=None,
        version=declaration.model_version,
        storage_uri=storage_uri,
        feature_version=FEATURE_VERSION,
        training_cutoff_tournament_id=cutoff_tournament_id,
        metrics=result.metrics,
        feature_importance=result.feature_importance,
        activate=True,
    )
    return ShiftTrainingOutcome(algorithm_id=algorithm.id, artifact_id=artifact.id, metrics=result.metrics)
