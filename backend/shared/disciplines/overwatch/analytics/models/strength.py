"""Player strength: how a player's impact compared with everyone who had the same map result.

For one tournament, over its logged and scored maps::

    usual(result)  = playtime-weighted mean impact of every player-map with that result (win, loss, draw)
    strength(slot) = playtime-weighted mean of (impact - usual) * n / (n + SHRINK_MAPS)
    precision      = n / (n + SHRINK_MAPS)                                               n = the slot's scored maps

A slot is a roster row (``tournament.player.id``). The team result is removed on purpose, and only the tournament's own
maps are read, so nothing from another date leaks in and no fitted constant is stored.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Final

import numpy as np
import pandas as pd
from scipy.special import ndtr

__all__ = ("SHRINK_MAPS", "impact_score_within_role", "player_strength", "stabilize_small_cohort_impact")

#: Maps' worth of doubt: the map-to-map variance is about three times the variance between players.
SHRINK_MAPS: Final = 3.0

_SLOT = ["tournament_id", "player_id"]
_CONTRIBUTION = "contrib_"
_COLUMNS = [*_SLOT, "role", "rank", "raw_value", "confidence", "log_coverage", "match_count", "contributions"]


def player_strength(maps: pd.DataFrame, roles: Mapping[int, str]) -> pd.DataFrame:
    """One row per roster slot: ``tournament_id, player_id, role, rank, raw_value, confidence, log_coverage,
    match_count, contributions``. Slots without a scored map get no row.

    ``maps`` is the frame of ``extract_match_features``; ``roles`` the played role of each slot, which replaces the
    roster role where known. ``confidence`` is the precision, ``log_coverage`` the scored share of the slot's logged
    maps. ``contributions`` holds every ``contrib_*`` stat of the impact after the same three steps, the largest first:
    reasons for the strength, not a split of it. They need not add up to ``raw_value``, because the impact also
    subtracts its role's usual total, which no stat carries.
    """
    if maps.empty:
        return pd.DataFrame(columns=_COLUMNS)
    scored = maps[(maps["hero_time_played"].fillna(0) > 0) & maps["impact_points"].notna()]
    if scored.empty:
        return pd.DataFrame(columns=_COLUMNS)

    seconds = scored["hero_time_played"].astype(float)
    parts = [column for column in scored.columns if column.startswith(_CONTRIBUTION)]
    # A stat nobody observed on a map moved the impact by nothing.
    values = scored[["impact_points", *parts]].astype(float).fillna(0.0)

    same_result = [scored["tournament_id"], np.sign(scored["score_delta"].astype(float))]
    played = values.mul(seconds, axis=0)
    usual = played.groupby(same_result).transform("sum").div(seconds.groupby(same_result).transform("sum"), axis=0)

    slot = [scored[column] for column in _SLOT]
    count = seconds.groupby(slot, sort=False).size()
    precision = count / (count + SHRINK_MAPS)
    above_usual = values.sub(usual).mul(seconds, axis=0).groupby(slot, sort=False).sum()
    strength = above_usual.mul(precision / seconds.groupby(slot, sort=False).sum(), axis=0)

    out = scored.groupby(_SLOT, sort=False)[["role", "rank"]].first()
    out["role"] = [roles.get(int(player), role) for (_, player), role in zip(out.index, out["role"], strict=True)]
    out["raw_value"] = strength["impact_points"]
    out["confidence"] = precision
    out["log_coverage"] = count / maps.groupby(_SLOT).size()
    out["match_count"] = count
    codes = [column.removeprefix(_CONTRIBUTION) for column in parts]
    # The key stays ``shap``: a storage key the frontend of the previous release reads as well.
    out["contributions"] = [
        sorted(
            ({"feature": code, "shap": float(part), "value": None} for code, part in zip(codes, row, strict=True)),
            key=lambda entry: abs(entry["shap"]),
            reverse=True,
        )
        for row in strength.loc[out.index, parts].to_numpy()
    ]
    return out.reset_index()[_COLUMNS]


def impact_score_within_role(per_player: pd.DataFrame) -> pd.Series:
    """Convert ``raw_value`` to ``impact_score`` 0-100 via per-(tournament, role) percentile."""
    if per_player.empty:
        return pd.Series(dtype=float)
    out = per_player.groupby(["tournament_id", "role"], dropna=False)["raw_value"].rank(pct=True) * 100.0
    out.name = "impact_score"
    return out


def stabilize_small_cohort_impact(per_player: pd.DataFrame, *, min_cohort: int = 8) -> pd.DataFrame:
    """Replace the noisy empirical percentile with a smooth one for tiny cohorts.

    An empirical percentile rank over a handful of players collapses to a few
    coarse values (0/25/50/75/100 for n=5) and is unstable. For
    ``(tournament, role)`` groups smaller than ``min_cohort`` we instead map the
    already shrunk ``local_zscore`` (see :mod:`local_performance`) through the
    standard-normal CDF, so small samples are pulled toward a neutral 50 rather
    than claiming spurious extremes. Larger cohorts keep the empirical rank.

    Requires ``local_zscore`` (attached by ``attach_local_performance``); a
    no-op when it is missing.
    """
    if per_player.empty or "local_zscore" not in per_player.columns:
        return per_player
    out = per_player.copy()
    sizes = out.groupby(["tournament_id", "role"], dropna=False)["player_id"].transform("size")
    small = sizes < min_cohort
    if small.any():
        z = pd.to_numeric(out.loc[small, "local_zscore"], errors="coerce").fillna(0.0)
        out.loc[small, "impact_score"] = ndtr(z.to_numpy()) * 100.0
    return out
