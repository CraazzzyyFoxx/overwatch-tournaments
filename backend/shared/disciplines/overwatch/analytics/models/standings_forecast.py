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


#: How many matches are drawn at once: tens of megabytes, whatever the field.
_BATCH = 2_000_000


def _play(
    home: np.ndarray, away: np.ndarray, p_home: np.ndarray, n_teams: int, n_iter: int, rng: np.random.Generator
) -> np.ndarray:
    """The place of every team, ``n_iter`` x teams; a match is ``home[i]`` against ``away[i]``.

    More wins first, then the map differential, then a lot. Only the winner of a match is modelled, so its margin is
    drawn too: two maps with chance ``2 * p_win - 1``, else one. An expected win tends to be a sweep and an upset is
    always narrow, so of two teams with equal wins the one that wins more convincingly is ahead.
    """
    positions = np.empty((n_iter, n_teams), dtype=np.int16)
    most = int(np.bincount(np.concatenate([home, away]), minlength=n_teams).max())
    win = 4 * most + 1  # outweighs any map differential
    teams = np.zeros((2, len(home), n_teams), dtype=np.float32)
    teams[0, np.arange(len(home)), home] = teams[1, np.arange(len(away)), away] = 1
    step = max(1, _BATCH // len(home))
    for start in range(0, n_iter, step):
        shape = (min(step, n_iter - start), len(home))
        home_won = rng.random(shape) < p_home
        margin = 1 + (rng.random(shape) < 2 * np.where(home_won, p_home, 1 - p_home) - 1)
        margin = np.where(home_won, margin, -margin)
        for_home = (win * home_won + margin).astype(np.float32)
        for_away = (win * ~home_won - margin).astype(np.float32)
        score = (for_home @ teams[0] + for_away @ teams[1]).astype(float)
        order = np.argsort(rng.random(score.shape) - score, axis=1)
        np.put_along_axis(positions[start : start + shape[0]], order, np.arange(1, n_teams + 1), axis=1)
    return positions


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

    team_index = {tid: idx for idx, tid in enumerate(team_ids)}
    known = matchups[matchups["home_team_id"].isin(team_index) & matchups["away_team_id"].isin(team_index)]
    positions = _play(
        known["home_team_id"].map(team_index).to_numpy(int),
        known["away_team_id"].map(team_index).to_numpy(int),
        known["p_home_wins"].to_numpy(float),
        len(team_ids),
        n_iter,
        rng,
    )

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
