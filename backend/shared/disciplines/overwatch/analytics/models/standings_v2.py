"""Standings v2 — pairwise win-probability + Monte Carlo bracket simulation.

Two stages:

**Stage A — Win-probability classifier.**

Trained on every historical encounter ``(home_team, away_team, won)`` with
features that capture pre-tournament team strength: avg/std rank gap plus the
OpenSkill mu snapshot (avg / max / std per side and their gaps). Champion is
XGBoost + isotonic calibration; a Logistic Regression baseline is fitted
alongside for sanity.

**Stage B — Monte Carlo simulator.**

Given the upcoming encounters for a tournament, runs ``n_iter`` simulations
sampling each result from the calibrated ``P(home wins)`` distribution and
tallies the resulting final standings. Aggregates ``mean_position``,
``p10_position``, ``p90_position`` and ``prob_top{1,3,8}`` per team plus a
16-bin position histogram for the UI.

Outputs land in ``analytics.standings_distribution``; the read
API derives the scalar ``predicted_place`` from ``round(mean_position)`` on
demand.
"""

from __future__ import annotations

import logging
import math
import typing
from dataclasses import dataclass, field

import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.calibration import CalibratedClassifierCV
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from shared.domain.analytics import MLModel, MLTrainDevice, align_features

__all__ = (
    "STANDINGS_FEATURE_ORDER",
    "WinProbabilityModel",
    "StandingsTrainingResult",
    "train_standings_v2",
    "simulate_standings",
)

logger = logging.getLogger(__name__)


# Feature order for the win-probability classifier.
#
# We INTENTIONALLY exclude ``home_avg_perf`` / ``away_avg_perf`` / ``perf_gap``
# from the model inputs: those are the player strength of the SAME
# tournament being predicted (computed after the fact from its maps) and
# therefore leak the very outcome we're trying to forecast. All remaining
# features are strictly pre-tournament (player ranks at registration time +
# OpenSkill mu snapshotted before the tournament).
#
# No head-to-head features: team ids are minted per tournament, so
# head-to-head history only exists for same-tournament rematches —
# information the pre-tournament forecast can never have.
#
# The mu spread features (max/std) carry what the roster average hides: a
# star-carried roster and a flat one with the same ``avg_mu`` do not win the
# same matches.
#
# The frames ALSO emit role mu gaps (``role_mu_gap_{tank,damage,support}``) and
# roster synergy (``{home,away}_synergy_{pairs,winrate}``, ``synergy_winrate_gap``)
# — deliberately NOT modelled: in a walk-forward ablation (standings Spearman
# vs realised places) both additions were noise the booster overfits. They
# stay in the frames so the ablation can be re-run as data grows; extend this
# tuple only with a walk-forward win in hand.
STANDINGS_FEATURE_ORDER: tuple[str, ...] = (
    "home_avg_rank",
    "away_avg_rank",
    "rank_gap",
    "home_std_rank",
    "away_std_rank",
    "home_avg_mu",
    "away_avg_mu",
    "mu_gap",
    "home_max_mu",
    "away_max_mu",
    "max_mu_gap",
    "home_std_mu",
    "away_std_mu",
)


def _xgboost_params(device: MLTrainDevice) -> dict[str, typing.Any]:
    """XGBoost constructor params for a device candidate."""
    if device == "cpu":
        return {"tree_method": "hist", "device": "cpu"}
    return {"tree_method": "hist", "device": "cuda"}


def _calibration_folds(n_rows: int) -> int:
    """CV folds for isotonic calibration, sized by the labelled row count.

    Isotonic regression needs a few hundred out-of-fold rows per calibrator to
    be stable; below ~500 rows two folds is all the data supports.
    """
    return int(min(5, max(2, n_rows // 250)))


def _feature_matrix(df: pd.DataFrame, feature_order: typing.Sequence[str]) -> pd.DataFrame:
    """Align + coerce to float, PRESERVING NaN.

    XGBoost handles missing values natively (learned default split direction).
    Filling with 0.0 was actively harmful: a roster with no rated history got
    ``mu = 0`` on a scale centred at ~25 — an absurd outlier the trees had to
    spend splits quarantining.
    """
    X = align_features(df, feature_order)
    return X.apply(pd.to_numeric, errors="coerce").astype(float)


@dataclass
class WinProbabilityModel(MLModel):
    """Calibrated XGB classifier + LogisticRegression baseline for sanity checks."""

    booster: CalibratedClassifierCV
    baseline: typing.Any
    feature_order: list[str] = field(default_factory=lambda: list(STANDINGS_FEATURE_ORDER))

    def predict_proba(self, df: pd.DataFrame) -> np.ndarray:
        if df.empty:
            return np.zeros(0, dtype=float)
        # NaN is a first-class value for XGBoost — see ``_feature_matrix``.
        return self.booster.predict_proba(_feature_matrix(df, self.feature_order))[:, 1]

    def predict(self, df: pd.DataFrame) -> pd.Series:
        return pd.Series(self.predict_proba(df), index=df.index, name="p_home_wins")


@dataclass
class StandingsTrainingResult:
    model: WinProbabilityModel
    metrics: dict[str, float]
    feature_importance: dict[str, float]


def _train_standings_v2_with_device(
    df: pd.DataFrame,
    *,
    val_df: pd.DataFrame | None = None,
    device: MLTrainDevice,
) -> StandingsTrainingResult:
    """Train the Stage-A win-probability classifier.

    ``df`` rows must contain feature columns from :data:`STANDINGS_FEATURE_ORDER`
    plus a ``home_won`` label (1 home wins, 0 home loses, 0.5 draws are dropped).
    """
    if df.empty:
        raise ValueError("training DataFrame is empty")

    labelled = df.dropna(subset=["home_won"]).copy()
    labelled = labelled[labelled["home_won"].isin([0.0, 1.0])]
    if labelled.empty:
        raise ValueError("no labelled encounters for standings v2")

    X = _feature_matrix(labelled, STANDINGS_FEATURE_ORDER)
    y = labelled["home_won"].astype(int).to_numpy()

    # Hyperparameters picked by walk-forward Spearman of the SIMULATED STANDINGS
    # against realised places, not per-encounter logloss: in this low-signal,
    # balancer-equalized domain logloss barely moves between variants, but the
    # deeper trees separate team strength far better than a heavily regularised
    # depth-3/mcw-10 fit. Calibration flatness is isotonic's job, not the booster's.
    base_xgb = xgb.XGBClassifier(
        objective="binary:logistic",
        eval_metric="logloss",
        max_depth=5,
        n_estimators=400,
        learning_rate=0.05,
        min_child_weight=1,
        subsample=0.8,
        colsample_bytree=0.8,
        verbosity=0,
        **_xgboost_params(device),
    )
    cv = _calibration_folds(len(y))
    calibrated = CalibratedClassifierCV(estimator=base_xgb, method="isotonic", cv=cv)
    calibrated.fit(X, y)

    # The linear baseline cannot digest NaN — impute for it only.
    baseline = make_pipeline(
        SimpleImputer(strategy="median"),
        StandardScaler(),
        LogisticRegression(max_iter=1000, C=1.0),
    )
    baseline.fit(X, y)

    yhat = calibrated.predict_proba(X)[:, 1]
    logloss = -float(
        np.mean(y * np.log(np.clip(yhat, 1e-9, 1 - 1e-9)) + (1 - y) * np.log(np.clip(1 - yhat, 1e-9, 1 - 1e-9)))
    )
    brier = float(np.mean((y - yhat) ** 2))
    metrics: dict[str, float] = {
        "logloss_train": logloss,
        "brier_train": brier,
        "n_rows": float(len(labelled)),
    }
    if val_df is not None and not val_df.empty:
        v = val_df.dropna(subset=["home_won"])
        v = v[v["home_won"].isin([0.0, 1.0])]
        if not v.empty:
            X_val = _feature_matrix(v, STANDINGS_FEATURE_ORDER)
            y_val = v["home_won"].astype(int).to_numpy()
            p_val = calibrated.predict_proba(X_val)[:, 1]
            metrics["logloss_val"] = -float(
                np.mean(
                    y_val * np.log(np.clip(p_val, 1e-9, 1 - 1e-9))
                    + (1 - y_val) * np.log(np.clip(1 - p_val, 1e-9, 1 - 1e-9))
                )
            )
            metrics["brier_val"] = float(np.mean((y_val - p_val) ** 2))
    for k, v in list(metrics.items()):
        if isinstance(v, float) and not math.isfinite(v):
            metrics[k] = 0.0

    # Feature importance from the underlying XGB (use first calibrator's booster).
    try:
        first_est = calibrated.calibrated_classifiers_[0].estimator
        importances = first_est.feature_importances_
    except Exception:  # pragma: no cover
        importances = [0.0] * len(STANDINGS_FEATURE_ORDER)
    feature_importance = {col: float(v) for col, v in zip(STANDINGS_FEATURE_ORDER, importances, strict=False)}

    model = WinProbabilityModel(booster=calibrated, baseline=baseline)
    return StandingsTrainingResult(model=model, metrics=metrics, feature_importance=feature_importance)


def train_standings_v2(
    df: pd.DataFrame,
    *,
    val_df: pd.DataFrame | None = None,
    devices: typing.Sequence[MLTrainDevice],
) -> StandingsTrainingResult:
    """Train Standings v2, trying ``devices`` in order (a CUDA candidate falls back to the next)."""
    last_exc: Exception | None = None
    for device in devices:
        try:
            result = _train_standings_v2_with_device(df, val_df=val_df, device=device)
            logger.info("Standings v2 trained device=%s", device)
            return result
        except Exception as exc:
            last_exc = exc
            if device == "cpu":
                raise
            logger.warning(
                "Standings v2 training failed on XGBoost device=%s; trying fallback if available: %s",
                device,
                exc,
            )
    if last_exc is not None:
        raise last_exc
    raise RuntimeError("no XGBoost training devices configured")


# ---------------------------------------------------------------------------
# Stage B — Monte Carlo bracket simulation
# ---------------------------------------------------------------------------


def _round_robin_standings(
    team_ids: typing.Sequence[int],
    matches: typing.Sequence[tuple[int, int, float]],
    rng: np.random.Generator,
) -> dict[int, int]:
    """Return ``{team_id: position}`` from a list of ``(home, away, p_home)`` matchups.

    Sampling: each match is decided by ``rng.random() < p_home``. Standings are
    ranked by descending wins, then by a **map differential** that mirrors real
    Overwatch tie-breaking instead of a pure coin flip. Since we only model the
    encounter winner (not the map score), the winner's map margin is sampled
    1 or 2 with the probability of a 2-map ("clean sweep") win rising with the
    **winner's own** win probability (``2·p_win − 1``): an expected win tends to
    be dominant, while a fluke upset stays a narrow 1-map win (``2·p_win − 1 ≤ 0``
    ⇒ always margin 1). So a team that wins its matches more convincingly edges
    ahead of an equal-win team; a random shuffle still breaks exact
    ``(wins, map_diff)`` ties fairly.
    """
    wins = dict.fromkeys(team_ids, 0)
    map_diff: dict[int, int] = dict.fromkeys(team_ids, 0)
    for home, away, p_home in matches:
        if home not in wins or away not in wins:
            continue
        if rng.random() < p_home:
            winner, loser, p_win = home, away, p_home
        else:
            winner, loser, p_win = away, home, 1.0 - p_home
        # Margin reflects the winner's dominance, not the matchup's a-priori
        # spread — so an upset win is recorded as narrow, not a 2-0 sweep.
        margin = 2 if rng.random() < (2.0 * p_win - 1.0) else 1
        wins[winner] += 1
        map_diff[winner] += margin
        map_diff[loser] -= margin
    # Sort: more wins → better position; map differential breaks win ties; a
    # shuffle only decides exact (wins, map_diff) ties.
    keys = list(wins.keys())
    rng.shuffle(keys)
    sorted_teams = sorted(keys, key=lambda tid: (-wins[tid], -map_diff[tid]))
    return {tid: idx + 1 for idx, tid in enumerate(sorted_teams)}


def _sharpen_probabilities(p: typing.Any, k: float) -> typing.Any:
    """Push calibrated win-probabilities away from 0.5 by exponent ``k``.

    ``sharpen(p, k) = p**k / (p**k + (1-p)**k)``. ``k == 1`` is a no-op; ``k > 1``
    makes probabilities more decisive so the Monte-Carlo standings spread out
    instead of collapsing to the median rank; ``k < 1`` would flatten them. The
    transform is symmetric around 0.5 (``sharpen(1-p) = 1 - sharpen(p)``) — it
    adds no home/away bias — and keeps 0.5 as a fixed point, so evenly-matched
    teams stay centred (spread is amplified, never invented). Inputs are clamped
    to ``[1e-6, 1-1e-6]`` so extreme values never yield 0/0.

    Accepts a scalar or an array; returns the matching shape.
    """
    arr = np.asarray(p, dtype=float)
    if k == 1.0:
        out = arr
    else:
        clipped = np.clip(arr, 1e-6, 1.0 - 1e-6)
        pk = clipped**k
        out = pk / (pk + (1.0 - clipped) ** k)
    return float(out) if np.ndim(out) == 0 else out


def simulate_standings(
    matchups: pd.DataFrame,
    team_ids: typing.Sequence[int],
    *,
    n_iter: int = 5000,
    rng: np.random.Generator | None = None,
    prob_sharpening: float = 1.0,
) -> pd.DataFrame:
    """Run the Monte Carlo simulator.

    ``matchups`` columns: ``home_team_id``, ``away_team_id``, ``p_home_wins``.
    Returns one row per team with ``mean_position``, ``median_position``,
    ``p10_position``, ``p90_position``, ``prob_top1``, ``prob_top3``,
    ``prob_top8``, and ``position_histogram`` (dict ``{position: count}``).

    ``prob_sharpening`` (>1) sharpens the per-match win-probabilities before
    sampling via :func:`_sharpen_probabilities`, widening the spread of predicted
    places across teams; ``1.0`` (default) leaves probabilities untouched.
    """
    rng = rng or np.random.default_rng()
    team_ids = list({int(t) for t in team_ids})
    if not team_ids:
        return pd.DataFrame()
    if matchups.empty:
        # No matchups to simulate — all teams tied at position 1.
        return pd.DataFrame(
            {
                "team_id": team_ids,
                "mean_position": [1.0] * len(team_ids),
                "median_position": [1.0] * len(team_ids),
                "p10_position": [1.0] * len(team_ids),
                "p90_position": [1.0] * len(team_ids),
                "prob_top1": [1 / len(team_ids)] * len(team_ids),
                "prob_top3": [1 / len(team_ids)] * len(team_ids),
                "prob_top8": [1 / len(team_ids)] * len(team_ids),
                "position_histogram": [{str(1): n_iter}] * len(team_ids),
            }
        )

    sharp_p = _sharpen_probabilities(matchups["p_home_wins"].to_numpy(dtype=float), prob_sharpening)
    triples = [
        (int(row.home_team_id), int(row.away_team_id), float(p))
        for row, p in zip(matchups.itertuples(), sharp_p, strict=False)
    ]

    n_teams = len(team_ids)
    positions = np.zeros((n_iter, n_teams), dtype=np.int16)
    team_index = {tid: idx for idx, tid in enumerate(team_ids)}

    for i in range(n_iter):
        standing = _round_robin_standings(team_ids, triples, rng)
        for tid, pos in standing.items():
            positions[i, team_index[tid]] = pos

    rows: list[dict[str, typing.Any]] = []
    for tid in team_ids:
        col = positions[:, team_index[tid]]
        hist: dict[str, int] = {}
        for pos, count in zip(*np.unique(col, return_counts=True), strict=False):
            hist[str(int(pos))] = int(count)
        rows.append(
            {
                "team_id": tid,
                "mean_position": float(col.mean()),
                "median_position": float(np.median(col)),
                "p10_position": float(np.percentile(col, 10)),
                "p90_position": float(np.percentile(col, 90)),
                "prob_top1": float((col <= 1).mean()),
                "prob_top3": float((col <= 3).mean()),
                "prob_top8": float((col <= 8).mean()),
                "position_histogram": hist,
            }
        )
    return pd.DataFrame(rows)
