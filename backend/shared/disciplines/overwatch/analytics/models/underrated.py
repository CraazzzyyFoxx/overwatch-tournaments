"""The chance that a player's rank is set too low, from their tournament.

The outcome it is fitted to: at the player's next tournament in the same community and role the rank is raised by 200 or
more beyond the median change of the players who came back. ``analytics-service/fit_underrated_weights.py`` fits the
weights and is run by hand; nothing learns at runtime.
"""

from __future__ import annotations

import math
import typing
from typing import Final

import numpy as np
import pandas as pd

from ...underrated import KIND
from ...underrated_weights import INTERCEPT, WEIGHTS

__all__ = ("FEATURES", "estimate_underrated", "underrated_features")

FEATURES: Final = tuple(WEIGHTS)
SHOW_FROM: Final = 0.15
SHOW_SHARE: Final = 0.2
#: A reason is named when it raises the odds by a fifth or more. The rank scale is not a reason: it is the same for
#: everyone.
REASON_FROM: Final = 0.2
REASONS: Final = {
    "map_balance": "strong_team_result",
    "first": "first_appearance",
    "strength": "high_strength",
    "rank_pct": "low_rank",
}
#: A field whose top rank is above this uses ranks to 5000, where a step of 200 is smaller.
WIDE_SCALE: Final = 3000


def underrated_features(rows: pd.DataFrame) -> pd.DataFrame:
    """One row per tournament, person and role (a league holds several slots of one person: the last), with
    ``FEATURES``."""
    slot = [rows["tournament_id"], rows["user_id"], rows["role"]]
    first = rows["shift_one"].isna().groupby(slot).transform("any")
    rows = rows.assign(first=first.astype(float)).drop_duplicates(["tournament_id", "user_id", "role"], keep="last")
    return rows.assign(
        map_balance=(rows["wins"] - rows["losses"]) / (rows["wins"] + rows["losses"] + 3.0),
        logged=rows["strength"].notna(),
        strength=rows["strength"].fillna(0.0),
        rank_pct=rows.groupby(["tournament_id", "role"])["rank"].rank(pct=True),
        wide=(rows.groupby("tournament_id")["rank"].transform("max") > WIDE_SCALE).astype(float),
    )


def estimate_underrated(rows: pd.DataFrame) -> list[dict[str, typing.Any]]:
    """Marks of one tournament: the chance that the next rank is raised by 200 or more beyond the field."""
    if rows.empty:
        return []
    frame = underrated_features(rows)
    frame = frame[frame["logged"]]
    pull = pd.DataFrame({f: weight * (frame[f] - mean) / sd for f, (weight, mean, sd) in WEIGHTS.items()})
    estimate = 1.0 / (1.0 + np.exp(-(INTERCEPT + pull.sum(axis=1))))
    top = estimate.nlargest(math.ceil(SHOW_SHARE * len(frame)))
    out = []
    for index, chance in top[top >= SHOW_FROM].items():
        why = pull.loc[index, list(REASONS)].sort_values(ascending=False)
        out.append(
            {
                "player_id": int(frame.at[index, "player_id"]),
                "kind": KIND,
                "score": float(chance),
                "confidence": float(frame.at[index, "confidence"]),
                "reasons": [REASONS[f] for f, value in why.items() if value >= REASON_FROM],
                "evidence": {f: float(frame.at[index, f]) for f in FEATURES},
            }
        )
    return out
