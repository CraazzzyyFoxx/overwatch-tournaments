"""The teams of a tournament as the win model reads them, and the pairs it is asked about.

A team is its mean rank and the Elo of its people from every earlier tournament of the game, whatever community held it.
The analytics module owns the reads and the replay; this file decides which tournaments are history.
"""

from __future__ import annotations

import itertools
import typing

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.chrono import tournament_chrono_key
from src.core.analytics_exports import analytics_exports

__all__ = ("build_forecast_frame", "build_series_frame", "build_team_priors")


async def _history(session: AsyncSession, tournament_ids: typing.Collection[int], *, discipline: str) -> pd.Series:
    """``tournament id -> start`` of every tournament that counts, first to last, up to the last of ``tournament_ids``.

    Hidden tournaments and tournaments of hidden workspaces do not count.
    """
    start, end, tid = tournament_chrono_key()
    last = (
        sa.select(start.label("start"), end.label("end"), tid.label("id"))
        .where(tid.in_(tournament_ids))
        .order_by(start.desc(), end.desc(), tid.desc())
        .limit(1)
        .subquery()
    )
    rows = await session.execute(
        sa.select(tid, start)
        .join(models.Workspace, models.Workspace.id == models.Tournament.workspace_id)
        .join(last, sa.tuple_(start, end, tid) <= sa.tuple_(last.c.start, last.c.end, last.c.id))
        .where(
            models.Tournament.discipline == discipline,
            models.Tournament.is_hidden.is_(False),
            models.Workspace.is_hidden.is_(False),
        )
        .order_by(start, end, tid)
    )
    history = dict(rows.all())
    return pd.Series(list(history.values()), index=list(history), dtype="datetime64[ns, UTC]")


async def build_team_priors(
    session: AsyncSession,
    tournament_id: int,
    *,
    discipline: str,
    workspace_id: int | None = None,
) -> pd.DataFrame:
    """``team_id, rank, elo`` of the tournament's teams before it starts; a team without a roster is left out.

    Nothing that happened inside the tournament is read. Deliberately uncached: its rosters are still being assembled.
    """
    exports = analytics_exports(discipline)
    teams = await exports.team_rank_stats(session, [tournament_id], workspace_id=workspace_id)
    earlier = [t for t in (await _history(session, [tournament_id], discipline=discipline)).index if t != tournament_id]
    series = await exports.load_series(session, earlier)
    elo = exports.replay_elo(series, await exports.load_rosters(session, [*earlier, tournament_id]), earlier)
    return teams.assign(elo=teams["team_id"].map(elo))[["team_id", "rank", "elo"]]


def build_forecast_frame(teams: pd.DataFrame, *, discipline: str) -> pd.DataFrame:
    """Virtual double round robin over ``teams``: every ordered pair with both sides' features. Empty for one team.

    The tournament's own encounters are never simulated here. Who meets in a semifinal is decided by who won the
    quarterfinals, so ranking by wins over that schedule restates how far each team got: eight *identical* teams on a
    played bracket give the finalists a 28% chance of first place and the round-one losers 1.5%. And an unplayed bracket
    has no schedule at all, while its field is known and worth forecasting.
    """
    pairs = pd.DataFrame(itertools.permutations(teams["team_id"], 2), columns=["home_team_id", "away_team_id"])
    return analytics_exports(discipline).pair_features(pairs, teams)


async def build_series_frame(
    session: AsyncSession,
    tournament_ids: typing.Sequence[int],
    *,
    discipline: str,
) -> pd.DataFrame:
    """One row per finished series of these tournaments: its maps and both sides' features from before its tournament.

    A tournament that does not count as history (:func:`_history`) gives no rows.
    """
    if not tournament_ids:
        return pd.DataFrame()
    exports = analytics_exports(discipline)
    history = await _history(session, tournament_ids, discipline=discipline)
    order = list(history.index)
    series = await exports.load_series(session, order)
    elo = exports.replay_elo(series, await exports.load_rosters(session, order), order)
    ranks = await exports.team_rank_stats(session, tournament_ids)
    fields = ranks.assign(elo=ranks["team_id"].map(elo)).groupby("tournament_id")
    wanted = series[series["tournament_id"].isin(set(tournament_ids))]
    frames = [
        exports.pair_features(rows, fields.get_group(tournament_id)).assign(started_at=history[tournament_id])
        for tournament_id, rows in wanted.groupby("tournament_id", sort=False)
        if tournament_id in fields.groups
    ]
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()
