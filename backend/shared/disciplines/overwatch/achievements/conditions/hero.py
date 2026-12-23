"""hero_stat / hero_kd_best — hero-specific conditions.

Grain: user_tournament for hero_kd_best, user_match for hero_stat.
"""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.domain.achievements.context import EvalContext
from shared.models.achievements.achievement import AchievementGrain
from shared.repository.stats_queries import player_lines, stat_value

from . import ResultSet, register, stat_param
from .stat_threshold import OPERATORS


@register(
    "hero_stat",
    grain=AchievementGrain.user_match,
    description="Per-map stat while playing one specific hero",
    required=("hero_slug", "stat", "op", "value"),
    validate_params=stat_param,
    depends_on=("stats.fact",),
)
async def execute_hero_stat(
    session: AsyncSession,
    params: dict[str, Any],
    context: EvalContext,
) -> ResultSet:
    """Per-hero stat in a match. Grain: user_match."""
    hero_slug = params["hero_slug"]
    from . import resolve_stat_name

    stat = resolve_stat_name(params["stat"])
    op = params["op"]
    value = params["value"]

    op_fn = OPERATORS[op]
    lines = player_lines(discipline="overwatch")
    measured = stat_value(lines.c["values"], stat, discipline="overwatch")

    query = (
        sa.select(
            lines.c.player_id,
            lines.c.tournament_id,
            lines.c.match_id,
        )
        .select_from(lines)
        .join(models.CatalogEntity, models.CatalogEntity.id == lines.c.entity_id)
        .where(
            models.CatalogEntity.kind == "character",
            models.CatalogEntity.discipline == "overwatch",
            models.CatalogEntity.slug == hero_slug,
            measured.is_not(None),
            op_fn(measured, value),
            lines.c.workspace_id == context.workspace_id,
            # Mix stats live only inside the mix (mix encounters have no tournament).
            lines.c.tournament_id.is_not(None),
        )
    )

    if context.tournament:
        query = query.where(lines.c.tournament_id == context.tournament.id)

    result = await session.execute(query)
    return {(row[0], row[1], row[2]) for row in result}


@register(
    "hero_kd_best",
    grain=AchievementGrain.user_tournament,
    description="Best K/D on a hero across the tournament",
    optional=("hero_slug", "min_match_time", "min_matches", "min_time"),
    depends_on=("stats.fact",),
)
async def execute_hero_kd_best(
    session: AsyncSession,
    params: dict[str, Any],
    context: EvalContext,
) -> ResultSet:
    """Best K/D for a hero in tournament. Grain: user_tournament.

    One query answers every hero: the catalog seeds a rule per hero, and running
    this per rule would be an N+1 of identical scans.
    The per-hero winners are memoized on the run's ``leaf_cache`` and the rule's
    ``hero_slug`` is applied afterwards. Equivalent to filtering in SQL: the
    window already partitions by hero, so other heroes never change a rank.
    """
    hero_slug = params.get("hero_slug")
    min_time = params.get("min_time", 600)
    min_matches = params.get("min_matches", 3)
    min_match_time = params.get("min_match_time", 60)  # per-match minimum playtime

    cache_key = (
        "hero_kd_best",
        context.discipline,
        context.workspace_id,
        context.tournament.id if context.tournament else None,
        min_time,
        min_matches,
        min_match_time,
    )
    by_hero = context.leaf_cache.get(cache_key)
    if by_hero is None:
        by_hero = await _hero_kd_best_by_slug(session, context, min_time, min_matches, min_match_time)
        context.leaf_cache[cache_key] = by_hero

    if hero_slug:
        return set(by_hero.get(hero_slug, ()))
    return set().union(*by_hero.values())


async def _hero_kd_best_by_slug(
    session: AsyncSession,
    context: EvalContext,
    min_time: float,
    min_matches: int,
    min_match_time: float,
) -> dict[str, set[tuple[int, int]]]:
    """``{hero_slug: {(user_id, tournament_id)}}`` — each hero's best K/D per tournament."""
    lines = player_lines(discipline="overwatch")
    eliminations, deaths, time_played = (
        stat_value(lines.c["values"], code, discipline="overwatch")
        for code in ("eliminations", "deaths", "hero_time_played")
    )
    # One line per player, match and hero; a stat nobody observed counts 0, a line with none of the three is no match.
    qualified = sa.select(
        lines.c.player_id,
        lines.c.tournament_id,
        lines.c.match_id,
        lines.c.entity_id,
        sa.func.coalesce(eliminations, 0).label("eliminations"),
        sa.func.coalesce(deaths, 0).label("deaths"),
        sa.func.coalesce(time_played, 0).label("time_played"),
    ).where(
        lines.c.entity_id.is_not(None),
        sa.func.coalesce(time_played, eliminations, deaths).is_not(None),
        sa.func.coalesce(time_played, 0) >= min_match_time,
        lines.c.workspace_id == context.workspace_id,
        # Mix stats live only inside the mix (mix encounters have no tournament).
        lines.c.tournament_id.is_not(None),
    )
    if context.tournament:
        qualified = qualified.where(lines.c.tournament_id == context.tournament.id)
    qualified_matches = qualified.subquery("qualified_matches")

    def total(name: str) -> sa.ColumnElement[float]:
        # In match order, not the plan's: one last bit decides whether two players' K/D tie.
        return sa.func.sum(aggregate_order_by(qualified_matches.c[name], qualified_matches.c.match_id))

    # Aggregate across matches: per-user-per-hero-per-tournament
    agg = (
        sa.select(
            qualified_matches.c.player_id,
            qualified_matches.c.tournament_id,
            qualified_matches.c.entity_id,
            (total("eliminations") / sa.func.nullif(total("deaths"), 0)).label("kd"),
            total("eliminations").label("eliminations"),
            total("time_played").label("time_played"),
        )
        .group_by(
            qualified_matches.c.player_id,
            qualified_matches.c.tournament_id,
            qualified_matches.c.entity_id,
        )
        .having(
            total("time_played") >= min_time,
            sa.func.count() >= min_matches,
        )
    ).subquery("agg")

    # Best K/D per hero per tournament; of equal ones the player with more eliminations, then the one who needed less time.
    best = (
        sa.select(
            agg.c.player_id,
            agg.c.tournament_id,
            agg.c.entity_id,
            sa.func.row_number()
            .over(
                partition_by=[agg.c.tournament_id, agg.c.entity_id],
                order_by=(agg.c.kd.desc(), agg.c.eliminations.desc(), agg.c.time_played, agg.c.player_id),
            )
            .label("rn"),
        )
    ).subquery("best")

    final = (
        sa.select(best.c.player_id, best.c.tournament_id, models.CatalogEntity.slug)
        .join(models.CatalogEntity, models.CatalogEntity.id == best.c.entity_id)
        .where(
            best.c.rn == 1,
            models.CatalogEntity.kind == "character",
            models.CatalogEntity.discipline == "overwatch",
        )
    )

    by_hero: dict[str, set[tuple[int, int]]] = {}
    for user_id, tournament_id, slug in await session.execute(final):
        by_hero.setdefault(slug, set()).add((user_id, tournament_id))
    return by_hero
