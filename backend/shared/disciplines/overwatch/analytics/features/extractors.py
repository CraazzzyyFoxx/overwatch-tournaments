"""Feature extractors: SQL → pandas DataFrames at four granularities.

A player's match total is one packed ``stats.match_line`` row, so every stat is a
column of a single SQL query per granularity regardless of how many stats are
materialised.

Granularities:

- :func:`extract_match_features` — one row per ``(player_id, match_id)``,
  from the lines with ``entity_id IS NULL`` (already-summed per-match totals
  produced upstream by the parser).
- :func:`extract_tournament_features` — one row per ``(player_id, tournament_id)``
  with the roster context and the log coverage.
- :func:`extract_encounter_features` — pairwise team matchup vector per
  ``Encounter`` (input to the Stage-A win-probability classifier).

Round-level and per-hero granularities are intentionally separate from the
match/tournament feature frames. The round-level extractor below exists for
the ``throw`` detector, which needs within-encounter changepoints rather than
whole-tournament aggregates.
"""

from __future__ import annotations

import typing

import numpy as np
import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.enums import LogStatsName
from shared.core.impact import CONTRIBUTION_STATS
from shared.repository.stats_queries import player_lines, round_facts, stat_value, team_scores
from shared.services.workspace_scope import workspace_scope_filter

__all__ = (
    "STAT_COLUMNS",
    "extract_match_features",
    "extract_tournament_features",
    "extract_encounter_features",
    "extract_round_residuals",
)


# ---------------------------------------------------------------------------
# Stat catalogue
# ---------------------------------------------------------------------------

#: What the strength of a player is computed from: one output column per stat, named by its code.
STAT_COLUMNS: tuple[LogStatsName, ...] = (
    LogStatsName.HeroTimePlayed,
    LogStatsName.ImpactPoints,
    *CONTRIBUTION_STATS.values(),
)


# ---------------------------------------------------------------------------
# Match-level extractor
# ---------------------------------------------------------------------------


async def extract_match_features(
    session: AsyncSession,
    tournament_ids: typing.Iterable[int],
    *,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> pd.DataFrame:
    """Return per-(player, match) feature DataFrame for the given tournaments.

    Source ``stats.match_line`` rows with ``entity_id IS NULL`` are
    already-aggregated per-match totals: one row per member and match, holding
    every stat.

    Output columns (always present, NaN if missing):

    - **Identity**: ``tournament_id``, ``encounter_id``, ``match_id``,
      ``player_id``, ``user_id``, ``team_id``, ``home_team_id``, ``away_team_id``.
    - **Player context**: ``role``, ``rank``, ``is_newcomer``, ``is_home`` (bool).
    - **Match context**: ``home_score``, ``away_score``, ``score_delta`` (own minus
      opponent), ``map_id``, ``match_time`` (seconds).
    - **Stats** (one column per :data:`STAT_COLUMNS` entry).

    Workspace filtering: when ``workspace_id`` is provided, only matches whose
    tournament belongs to that workspace are returned.
    """
    tournament_ids = list(tournament_ids)
    if not tournament_ids:
        return pd.DataFrame()

    lines = player_lines(discipline="overwatch")

    def side(position: int, name: str) -> sa.Lateral:
        # A per-row index lookup: as a plain join the planner under-estimates both sides and nest-loops the score
        # subquery unparameterized, rescanning every match's scores per row. LIMIT keeps PostgreSQL from
        # flattening the LATERAL back into that join; (match, source position) holds at most one score anyway.
        scores = team_scores(discipline="overwatch", stat_code="score")
        return (
            sa.select(scores.c.tournament_team_id, sa.cast(scores.c.value, sa.Integer).label("score"))
            .where(scores.c.match_id == lines.c.match_id, scores.c.source_position == position)
            .limit(1)
            .lateral(name)
        )

    # The log's own sides, not the encounter slots.
    home, away = side(1, "home"), side(2, "away")
    query = (
        sa.select(
            models.Tournament.id.label("tournament_id"),
            lines.c.encounter_id,
            lines.c.match_id,
            lines.c.map_entity_id.label("map_id"),
            home.c.tournament_team_id.label("home_team_id"),
            away.c.tournament_team_id.label("away_team_id"),
            home.c.score.label("home_score"),
            away.c.score.label("away_score"),
            lines.c.duration_s.label("match_time"),
            lines.c.player_id.label("user_id"),
            lines.c.tournament_team_id.label("team_id"),
            models.Player.id.label("player_id"),
            models.Player.role.label("role"),
            models.Player.rank.label("rank"),
            models.Player.is_newcomer.label("is_newcomer"),
            *(
                stat_value(lines.c["values"], stat.value, discipline="overwatch").label(stat.value)
                for stat in STAT_COLUMNS
            ),
        )
        .select_from(lines)
        .join(models.Tournament, models.Tournament.id == lines.c.tournament_id)
        .join(home, sa.true())
        .join(away, sa.true())
        .join(
            models.Player,
            sa.and_(
                models.Player.team_id == lines.c.tournament_team_id,
                models.Player.tournament_id == lines.c.tournament_id,
                models.Player.workspace_member_id == lines.c.workspace_member_id,
            ),
        )
        .where(
            lines.c.tournament_id.in_(tournament_ids),
            lines.c.entity_id.is_(None),
            models.Player.is_substitution.is_(False),
            *workspace_scope_filter(workspace_id, workspace_ids),
        )
        .order_by(models.Tournament.id, lines.c.encounter_id, lines.c.match_id, lines.c.player_id, models.Player.id)
    )

    result = await session.execute(query)
    df = pd.DataFrame(result.mappings().all())
    if df.empty:
        return df

    # ---- derived columns ----
    # An all-unranked frame comes back as ``object`` ``None``s; readers expect a numeric ``rank``.
    df["rank"] = pd.to_numeric(df["rank"])
    df["is_home"] = df["team_id"] == df["home_team_id"]
    df["score_delta"] = df.apply(
        lambda r: (r["home_score"] - r["away_score"]) if r["is_home"] else (r["away_score"] - r["home_score"]),
        axis=1,
    )
    return df


# ---------------------------------------------------------------------------
# Tournament-level extractor (roll-up of match features)
# ---------------------------------------------------------------------------


async def extract_tournament_features(
    session: AsyncSession,
    tournament_ids: typing.Iterable[int],
    *,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> pd.DataFrame:
    """Return one row per logged ``(player, tournament)``: identity, roster context and log coverage.

    ``role``, ``rank`` and ``is_newcomer`` are the roster's, ``match_count`` the logged maps and ``log_coverage`` the
    share of them with playtime: what the Shift v2 frame starts from.
    """
    df = await extract_match_features(
        session,
        tournament_ids,
        workspace_id=workspace_id,
        workspace_ids=workspace_ids,
    )
    if df.empty:
        return df
    df["log_coverage"] = df["hero_time_played"].fillna(0) > 0
    by = ["tournament_id", "player_id", "user_id", "team_id"]
    return (
        df.groupby(by, sort=False, dropna=False)
        .agg(
            role=("role", "first"),
            rank=("rank", "first"),
            is_newcomer=("is_newcomer", "first"),
            match_count=("match_id", "size"),
            log_coverage=("log_coverage", "mean"),
        )
        .reset_index()
    )


# ---------------------------------------------------------------------------
# Encounter-level pairwise extractor
# ---------------------------------------------------------------------------


async def extract_encounter_features(
    session: AsyncSession,
    tournament_ids: typing.Iterable[int],
    *,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> pd.DataFrame:
    """Return one row per ``Encounter`` with pairwise team matchup features.

    Output columns:

    - Identity: ``encounter_id``, ``tournament_id``, ``home_team_id``, ``away_team_id``.
    - Aggregate ratings: ``home_avg_rank``, ``away_avg_rank``, ``rank_gap``,
      ``home_std_rank``, ``away_std_rank``.
    - Result (only filled for completed encounters): ``home_score``, ``away_score``,
      ``home_won`` (1/0/0.5 for draw).

    Note: opponent **OpenSkill mu** features are populated by
    :mod:`analytics-service.src.services.ml.features.opponent_strength` (it needs the
    historical replay machinery). This extractor only
    materialises the rank-based features that come straight from the DB.
    """
    tournament_ids = list(tournament_ids)
    if not tournament_ids:
        return pd.DataFrame()

    Player_h = sa.orm.aliased(models.Player)
    Player_a = sa.orm.aliased(models.Player)

    home_stats = (
        sa.select(
            Player_h.team_id.label("team_id"),
            sa.func.avg(Player_h.rank).label("avg_rank"),
            sa.func.coalesce(sa.func.stddev_samp(Player_h.rank), 0).label("std_rank"),
            sa.func.count(Player_h.id).label("player_count"),
        )
        .where(Player_h.is_substitution.is_(False))
        .group_by(Player_h.team_id)
        .subquery("home_stats")
    )
    away_stats = (
        sa.select(
            Player_a.team_id.label("team_id"),
            sa.func.avg(Player_a.rank).label("avg_rank"),
            sa.func.coalesce(sa.func.stddev_samp(Player_a.rank), 0).label("std_rank"),
            sa.func.count(Player_a.id).label("player_count"),
        )
        .where(Player_a.is_substitution.is_(False))
        .group_by(Player_a.team_id)
        .subquery("away_stats")
    )

    # Only a duel -- exactly two active seats, slot 1 and slot 2 -- has two-team features.
    first_seat = sa.orm.aliased(models.EncounterTeam, name="first_seat")
    second_seat = sa.orm.aliased(models.EncounterTeam, name="second_seat")
    query = (
        sa.select(
            models.Encounter.id.label("encounter_id"),
            models.Encounter.tournament_id.label("tournament_id"),
            first_seat.team_id.label("home_team_id"),
            second_seat.team_id.label("away_team_id"),
            first_seat.score.label("home_score"),
            second_seat.score.label("away_score"),
            first_seat.placement.label("home_placement"),
            second_seat.placement.label("away_placement"),
            home_stats.c.avg_rank.label("home_avg_rank"),
            home_stats.c.std_rank.label("home_std_rank"),
            away_stats.c.avg_rank.label("away_avg_rank"),
            away_stats.c.std_rank.label("away_std_rank"),
        )
        .select_from(models.Encounter)
        .join(
            models.Tournament,
            models.Tournament.id == models.Encounter.tournament_id,
        )
        .join(
            first_seat,
            sa.and_(
                first_seat.encounter_id == models.Encounter.id,
                first_seat.slot == 1,
                first_seat.active.is_(True),
            ),
        )
        .join(
            second_seat,
            sa.and_(
                second_seat.encounter_id == models.Encounter.id,
                second_seat.slot == 2,
                second_seat.active.is_(True),
            ),
        )
        .join(home_stats, home_stats.c.team_id == first_seat.team_id, isouter=True)
        .join(away_stats, away_stats.c.team_id == second_seat.team_id, isouter=True)
        .where(
            models.Encounter.slot_count == 2,
            models.Encounter.discipline == "overwatch",
            models.Encounter.tournament_id.in_(tournament_ids),
            *workspace_scope_filter(workspace_id, workspace_ids),
        )
        # Stated, not left to the plan: newest first, the order the frozen feature goldens hold.
        .order_by(models.Encounter.id.desc())
    )

    result = await session.execute(query)
    df = pd.DataFrame(result.mappings().all())
    if df.empty:
        return df

    # PostgreSQL ``AVG(...)`` / ``STDDEV_SAMP(...)`` return ``Decimal``; pandas
    # stores them as ``object`` dtype which XGBoost rejects downstream.
    for col in ("home_avg_rank", "away_avg_rank", "home_std_rank", "away_std_rank"):
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce").astype(float)

    df["rank_gap"] = df["home_avg_rank"] - df["away_avg_rank"]

    # home_won (slot 1 won): 1 if slot 1 placed ahead, 0 if behind, 0.5 for a shared place,
    # NaN while there is no result.
    def _outcome(row: pd.Series) -> float:
        first, second = row["home_placement"], row["away_placement"]
        if pd.isna(first) or pd.isna(second):
            return float("nan")
        if first < second:
            return 1.0
        if first > second:
            return 0.0
        return 0.5

    df["home_won"] = df.apply(_outcome, axis=1)
    df = df.drop(columns=["home_placement", "away_placement"])

    return df


# ---------------------------------------------------------------------------
# Round-level residual extractor (for throw detection)
# ---------------------------------------------------------------------------


def _normalise_round_residuals(df: pd.DataFrame) -> pd.DataFrame:
    """Attach peer-centred round residuals used by the throw detector.

    ``impact_points`` often move together for an entire team or match.
    A raw within-player z-score would therefore mark every player in a normal
    team-wide collapse as ``throw``. We first z-score each player's own series
    inside the encounter, then subtract the same-team same-round median. The
    resulting ``y_perf`` is a personal late-round deviation, not just a match
    trend.
    """
    if df.empty:
        return df

    df = df.copy()
    df["impact_points"] = pd.to_numeric(
        df["impact_points"],
        errors="coerce",
    ).astype(float)
    df = df.sort_values(["player_id", "encounter_id", "match_id", "source_round"]).reset_index(drop=True)
    df["round"] = df.groupby(["player_id", "encounter_id"], sort=False).cumcount() + 1

    player_group = df.groupby(["player_id", "encounter_id"], sort=False)["impact_points"]
    player_mean = player_group.transform("mean")
    player_std = player_group.transform(lambda values: values.std(ddof=0))
    df["_player_z"] = np.where(
        np.isfinite(player_std) & (player_std > 1e-9),
        (df["impact_points"] - player_mean) / player_std,
        0.0,
    ).astype(float)

    peer_keys = ["encounter_id", "round"]
    if "team_id" in df.columns:
        peer_keys.insert(1, "team_id")
    peer_group = df.groupby(peer_keys, sort=False)["_player_z"]
    peer_count = peer_group.transform("count")
    peer_median = peer_group.transform("median")
    df["y_perf"] = np.where(
        peer_count >= 3,
        df["_player_z"] - peer_median,
        df["_player_z"],
    ).astype(float)
    return df


async def extract_round_residuals(
    session: AsyncSession,
    tournament_id: int,
    *,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
) -> pd.DataFrame:
    """Return per-player round residual series for ``detect_throws``.

    The impact pipeline materialises ``impact_points`` for every scored round;
    players without a round impact fact drop out of that round.
    We standardise each player's within-encounter round series to z-scores so
    the detector can compare early vs late rounds on a stable scale even when
    absolute impact-point magnitudes differ sharply by role.
    """
    facts = round_facts(discipline="overwatch")
    query = (
        sa.select(
            facts.c.encounter_id.label("encounter_id"),
            facts.c.match_id.label("match_id"),
            facts.c.segment.label("source_round"),
            models.Player.id.label("player_id"),
            models.Player.team_id.label("team_id"),
            facts.c.value.label("impact_points"),
        )
        .select_from(facts)
        .join(models.Tournament, models.Tournament.id == facts.c.tournament_id)
        .join(
            models.Player,
            sa.and_(
                models.Player.team_id == facts.c.tournament_team_id,
                models.Player.tournament_id == facts.c.tournament_id,
                models.Player.workspace_member_id == facts.c.workspace_member_id,
            ),
        )
        .where(
            facts.c.tournament_id == tournament_id,
            facts.c.entity_id.is_(None),
            facts.c.stat_code == LogStatsName.ImpactPoints.value,
            models.Player.is_substitution.is_(False),
            *workspace_scope_filter(workspace_id, workspace_ids),
        )
        .order_by(models.Player.id, facts.c.encounter_id, facts.c.match_id, facts.c.segment)
    )
    rows = (await session.execute(query)).mappings().all()
    df = pd.DataFrame(rows)
    if df.empty:
        return df

    df = _normalise_round_residuals(df)
    return df[["player_id", "encounter_id", "round", "y_perf"]]
