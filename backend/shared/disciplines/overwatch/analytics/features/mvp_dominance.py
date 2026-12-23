"""Raw match-log MVP dominance.

Performance v2 ``impact`` measures *outperformance vs the pre-match win
expectation* — it deliberately gives little credit to a strong player who wins
"as expected" on a favoured team. That misses a textbook under-ranked profile:
a player who consistently tops the raw per-match scoreboard (the match log's
``impact_rank``, i.e. "MVP place") well above their division.

This module derives that raw-dominance signal straight from the match log:

    mvp_dominance = mean over the player's tournament matches of
                    (lobby_size - impact_rank) / (lobby_size - 1)

``impact_rank`` is the match MVP position (1 = best, ties share a place); so the
score is 1.0 for a player who is always match MVP, ~0.5 for a median player and
0.0 for a player who is always last. ``lobby_size`` counts the players that have
a rank in that match: unscored players (no hero class, too little playtime, no
baselines) carry no ``impact_rank`` and are not part of the lobby. It is
consumed by the smurf detector (flag a consistent raw dominator) and as a
secondary lift for the Shift v2 individual modifier (so such a player actually
moves, not only gets flagged) — both only once the player has
:data:`MVP_MIN_MATCHES` logged matches.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.enums import LogStatsName
from shared.repository.stats_queries import player_lines, stat_value

__all__ = ("MVP_MIN_MATCHES", "compute_mvp_dominance", "dominance_from_impact_ranks")

# A dominance mean over fewer logged matches is noise: both consumers treat it as neutral below this count.
MVP_MIN_MATCHES: int = 5


def dominance_from_impact_ranks(df: pd.DataFrame) -> pd.DataFrame:
    """Reduce per-match MVP ranks to per-player dominance.

    Input columns: ``player_id``, ``match_id``, ``impact_rank`` (1 = match MVP).
    Returns ``player_id``, ``mvp_dominance`` (∈ [0, 1]), ``mvp_matches``.
    """
    cols = ["player_id", "mvp_dominance", "mvp_matches"]
    if df.empty:
        return pd.DataFrame(columns=cols)

    frame = df.copy()
    frame["impact_rank"] = pd.to_numeric(frame["impact_rank"], errors="coerce")
    frame = frame.dropna(subset=["player_id", "match_id", "impact_rank"])
    if frame.empty:
        return pd.DataFrame(columns=cols)

    lobby_n = frame.groupby("match_id")["player_id"].transform("nunique")
    # 1.0 at rank 1 (MVP), 0.0 at the bottom; single-player lobbies are neutral.
    frame["dominance"] = np.where(
        lobby_n > 1,
        ((lobby_n - frame["impact_rank"]) / (lobby_n - 1)).clip(0.0, 1.0),
        0.5,
    )
    out = (
        frame.groupby("player_id")
        .agg(mvp_dominance=("dominance", "mean"), mvp_matches=("match_id", "nunique"))
        .reset_index()
    )
    out["player_id"] = out["player_id"].astype(int)
    return out[cols]


async def compute_mvp_dominance(
    session: AsyncSession,
    tournament_id: int,
) -> pd.DataFrame:
    """Per-player raw MVP dominance for one tournament (keyed by ``player_id``).

    Reads the whole-match ``ImpactRank`` (hero-agnostic), scoped to the
    tournament via the encounter, and maps each match participant back to their
    tournament ``player_id``. The lobby of a match is the players that have a
    rank in it. Empty when no match log exists.
    """
    lines = player_lines(discipline="overwatch")
    impact_rank = stat_value(lines.c["values"], LogStatsName.ImpactRank.value, discipline="overwatch")
    query = (
        sa.select(
            models.Player.id.label("player_id"),
            lines.c.match_id.label("match_id"),
            impact_rank.label("impact_rank"),
        )
        .select_from(lines)
        .join(
            models.Player,
            sa.and_(
                models.Player.tournament_id == tournament_id,
                models.Player.workspace_member_id == lines.c.workspace_member_id,
                models.Player.team_id == lines.c.tournament_team_id,
            ),
        )
        .where(
            lines.c.tournament_id == tournament_id,
            models.Player.is_substitution.is_(False),
            impact_rank.is_not(None),
            lines.c.entity_id.is_(None),
        )
    )
    df = pd.DataFrame((await session.execute(query)).mappings().all())
    return dominance_from_impact_ranks(df)
