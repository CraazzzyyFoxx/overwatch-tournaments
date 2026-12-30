"""How strong a team is and how a series between two teams ends.

A team's strength is ``N(rank_weight * rank + elo_weight * elo, spread**2)``: what its ranks and its people's past results
say before the tournament, and how far off that usually is. The home side wins one map with probability
``sigmoid(home strength - away strength)`` and a series is its maps, so a best of 2 can end in a draw.
:func:`posterior` corrects the strengths by the maps already played.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from scipy.special import expit

from shared.domain.analytics import MLModel, align_features

__all__ = (
    "WIN_FEATURE_ORDER",
    "StandingsTrainingResult",
    "WinModel",
    "field_features",
    "posterior",
    "train_win_model",
)

WIN_FEATURE_ORDER: tuple[str, ...] = ("home_rank", "away_rank", "home_elo", "away_elo")

#: Weak priors on the two weights: without them recent communities, whose rank gaps are larger, get overconfident odds.
RANK_RIDGE = 10.0
ELO_RIDGE = 0.3
#: A tournament counts half as much in the fit every two years.
HALF_LIFE = pd.Timedelta(days=730)

# Odd-symmetric nodes, so swapping the sides gives exactly ``1 - p``.
_NODES, _NODE_WEIGHTS = np.polynomial.hermite_e.hermegauss(21)
_NODE_WEIGHTS = _NODE_WEIGHTS / _NODE_WEIGHTS.sum()


def field_features(teams: pd.DataFrame) -> pd.DataFrame:
    """``team_id, rank, elo`` of one field on the model's scale: hundreds of rank points and Elo, both minus the field's
    mean. A missing value counts as that mean."""
    values = pd.DataFrame({"rank": teams["rank"].astype(float) / 100.0, "elo": teams["elo"].astype(float)})
    return (values - values.mean()).fillna(0.0).assign(team_id=teams["team_id"])


@dataclass
class WinModel(MLModel):
    rank_weight: float
    elo_weight: float
    spread: float
    feature_order: list[str] = field(default_factory=lambda: list(WIN_FEATURE_ORDER))

    def prior(self, teams: pd.DataFrame) -> np.ndarray:
        """The mean strengths of a whole field (``team_id, rank, elo``), in its row order."""
        features = field_features(teams)
        return (self.rank_weight * features["rank"] + self.elo_weight * features["elo"]).to_numpy()

    def predict_proba(self, df: pd.DataFrame) -> np.ndarray:
        """P(home wins a best of 3) before the tournament. ``df`` carries :func:`field_features` of both sides."""
        x = align_features(df, self.feature_order).astype(float).fillna(0.0)
        gap = self.rank_weight * (x["home_rank"] - x["away_rank"]) + self.elo_weight * (x["home_elo"] - x["away_elo"])
        p = expit(gap.to_numpy()[:, None] + np.sqrt(2.0) * self.spread * _NODES)
        return (p * p * (3.0 - 2.0 * p)) @ _NODE_WEIGHTS

    def predict(self, df: pd.DataFrame) -> pd.Series:
        return pd.Series(self.predict_proba(df), index=df.index, name="p_home_wins")


@dataclass
class StandingsTrainingResult:
    model: WinModel
    metrics: dict[str, float]
    feature_importance: dict[str, float]


def _newton(
    mean: np.ndarray, spread: float, home: np.ndarray, away: np.ndarray, won: np.ndarray, maps: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """The most likely strengths after the played maps, and their precision matrix."""
    prior_precision = np.eye(len(mean)) / spread**2
    strengths = mean.copy()
    precision = prior_precision
    for _ in range(5):
        p = expit(strengths[home] - strengths[away])
        surprise, weight = won - maps * p, maps * p * (1.0 - p)
        gradient = -(strengths - mean) / spread**2
        np.add.at(gradient, home, surprise)
        np.add.at(gradient, away, -surprise)
        precision = prior_precision.copy()
        np.add.at(precision, (home, home), weight)
        np.add.at(precision, (away, away), weight)
        np.add.at(precision, (home, away), -weight)
        np.add.at(precision, (away, home), -weight)
        step = np.linalg.solve(precision, gradient)
        strengths = strengths + step
        if np.abs(step).max(initial=0.0) < 1e-4:
            break
    return strengths, precision


def posterior(
    mean: np.ndarray, spread: float, home: np.ndarray, away: np.ndarray, won: np.ndarray, maps: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """The strengths after the played series, as their most likely values and covariance.

    ``home`` and ``away`` index ``mean``; ``won`` of the ``maps`` played went to the home side. No series: the prior.
    """
    strengths, precision = _newton(mean, spread, home, away, won, maps)
    return strengths, np.linalg.inv(precision)


def _log_evidence(
    mean: np.ndarray, spread: float, home: np.ndarray, away: np.ndarray, won: np.ndarray, maps: np.ndarray
) -> float:
    """Log probability of one tournament's maps with the strengths integrated out (Laplace)."""
    strengths, precision = _newton(mean, spread, home, away, won, maps)
    gap = strengths[home] - strengths[away]
    likelihood = (won * gap - maps * np.logaddexp(0.0, gap)).sum()
    off = ((strengths - mean) ** 2).sum() / spread**2
    return float(likelihood - 0.5 * off - 0.5 * np.linalg.slogdet(precision * spread**2)[1])


@dataclass(frozen=True, slots=True)
class _Tournament:
    weight: float
    features: np.ndarray  # teams x (rank, elo)
    home: np.ndarray
    away: np.ndarray
    won: np.ndarray
    maps: np.ndarray


def _pack(series: pd.DataFrame, latest: pd.Timestamp) -> _Tournament:
    seats = np.concatenate([series["home_team_id"].to_numpy(), series["away_team_id"].to_numpy()])
    _, first, index = np.unique(seats, return_index=True, return_inverse=True)
    sides = (series[["home_rank", "home_elo"]].to_numpy(float), series[["away_rank", "away_elo"]].to_numpy(float))
    won = series["home_maps"].to_numpy(float)
    return _Tournament(
        weight=float(0.5 ** ((latest - series["started_at"].iloc[0]) / HALF_LIFE)),
        features=np.nan_to_num(np.concatenate(sides)[first]),
        home=index[: len(series)],
        away=index[len(series) :],
        won=won,
        maps=won + series["away_maps"].to_numpy(float),
    )


def train_win_model(series: pd.DataFrame, *, val_df: pd.DataFrame | None = None) -> StandingsTrainingResult:
    """Fit the two weights and the spread by the maximum marginal likelihood of whole tournaments.

    ``series`` holds one row per finished series: ``tournament_id, started_at, home_team_id, away_team_id, home_maps,
    away_maps`` and :data:`WIN_FEATURE_ORDER`.
    """
    if series.empty:
        raise ValueError("no finished series to fit the win model on")
    latest = series["started_at"].max()
    tournaments = [_pack(rows, latest) for _, rows in series.groupby("tournament_id")]

    def loss(x: np.ndarray) -> float:
        weights, spread = x[:2], float(np.exp(x[2]))
        evidence = sum(
            t.weight * _log_evidence(t.features @ weights, spread, t.home, t.away, t.won, t.maps) for t in tournaments
        )
        return float(RANK_RIDGE * weights[0] ** 2 + ELO_RIDGE * weights[1] ** 2 - evidence)

    fit = minimize(loss, (0.1, 0.1, -0.4), method="Nelder-Mead", options={"xatol": 1e-3, "fatol": 1e-3})
    if not fit.success:
        raise ValueError(f"the win model did not converge: {fit.message}")
    model = WinModel(rank_weight=float(fit.x[0]), elo_weight=float(fit.x[1]), spread=float(np.exp(fit.x[2])))
    metrics = {"n_rows": float(len(series))}
    if val_df is not None:
        decided = val_df[val_df["home_maps"] != val_df["away_maps"]]
        if not decided.empty:
            home_won = (decided["home_maps"] > decided["away_maps"]).to_numpy(float)
            p = model.predict_proba(decided)
            metrics["logloss_val"] = -float(np.log(np.where(home_won == 1.0, p, 1.0 - p)).mean())
            metrics["brier_val"] = float(((home_won - p) ** 2).mean())
    return StandingsTrainingResult(
        model=model,
        metrics=metrics,
        feature_importance={"rank_weight": model.rank_weight, "elo_weight": model.elo_weight, "spread": model.spread},
    )
