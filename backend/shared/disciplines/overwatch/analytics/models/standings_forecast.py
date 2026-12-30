"""The forecast before a tournament: how its teams would place in a virtual double round robin.

Plays the given pairings ``n_iter`` times from each pairing's ``P(home wins)`` and counts the places: mean, median, p10, p90,
``prob_top{1,3,8}`` and the histogram of every team, for ``analytics.standings_distribution``. The read API derives the
scalar ``predicted_place`` from ``round(mean_position)``.
"""

from __future__ import annotations

import typing

import numpy as np
import pandas as pd

__all__ = ("simulate_standings",)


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


def simulate_standings(
    matchups: pd.DataFrame,
    team_ids: typing.Sequence[int],
    *,
    n_iter: int = 5000,
    rng: np.random.Generator | None = None,
) -> pd.DataFrame:
    """Run the Monte Carlo simulator.

    ``matchups`` columns: ``home_team_id``, ``away_team_id``, ``p_home_wins``.
    Returns one row per team with ``mean_position``, ``median_position``,
    ``p10_position``, ``p90_position``, ``prob_top1``, ``prob_top3``,
    ``prob_top8``, and ``position_histogram`` (dict ``{position: count}``).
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

    triples = [(int(row.home_team_id), int(row.away_team_id), float(row.p_home_wins)) for row in matchups.itertuples()]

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
