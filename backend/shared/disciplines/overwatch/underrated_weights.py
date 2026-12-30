"""Weights of the chance that a rank is set too low, written by ``analytics-service/fit_underrated_weights.py``; do not edit by hand."""

from typing import Final

FITTED_AT: Final = "2026-12-30T00:00:00+00:00"
OUTCOMES: Final = 7093
INTERCEPT: Final = -2.3531
#: feature -> (log-odds per standard deviation, mean, standard deviation)
WEIGHTS: Final[dict[str, tuple[float, float, float]]] = {
    "map_balance": (0.5845, -0.0545, 0.2824),
    "first": (0.2089, 0.1953, 0.3964),
    "strength": (0.1834, -0.0062, 0.7646),
    "rank_pct": (-0.1744, 0.5158, 0.2843),
    "wide": (0.2276, 0.053, 0.2241),
}
#: What an organizer's answer adds ("raise") or takes ("the rank is right"), in log-odds.
ANSWER: Final = 2.0
