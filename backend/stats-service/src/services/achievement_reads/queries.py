"""Achievement reads over rules + effective achievement rows."""

from __future__ import annotations

import typing
from dataclasses import dataclass
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.strategy_options import _AbstractLoad

from shared import models
from shared.core import pagination, utils
from shared.models.achievements.achievement import AchievementRule
from shared.repository.stats_reads import MatchReadContext, get_match_reads
from shared.services.achievement_effective import build_effective_achievement_rows_subquery, earned_in_sight
from shared.services.cache_generations import versioned
from shared.services.tournament.visibility import community_scope
from shared.services.user_cache import RARITY_GENERATIONS
from src.core import config

__all__ = ("AchievementQueries", "UserAchievementRow", "queries")

# Cache-key prefix for the per-workspace rarity aggregate. Misses after a write to the
# rosters, a user, an award, an override or a rule (``user_cache.RARITY_GENERATIONS``).
# The map is ``{rule_id: rarity}`` over every discipline: each rule's rarity already
# divides by its own discipline's players, so one entry per workspace is not game-mixed.
_RARITY_MAP_CACHE_KEY = "backend:achievement_rarity_map:{workspace_id}"


@dataclass(slots=True)
class UserAchievementRow:
    rule: AchievementRule
    tournament_id: int | None
    match_id: int | None
    qualified_at: datetime
    rarity: float | None


def _players_by_discipline(workspace_id: int | None) -> sa.Subquery:
    """Distinct players who took part in a tournament of each discipline (optionally of one workspace).

    A rule's rarity divides by *its own* game's population: Overwatch earners are never
    divided by League-only players.
    """
    query = (
        sa.select(
            models.Tournament.discipline.label("discipline"),
            sa.func.count(models.WorkspaceMember.player_id.distinct()).label("players"),
        )
        .select_from(models.Player)
        .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
        .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
        .group_by(models.Tournament.discipline)
    )
    if workspace_id:
        query = query.where(models.Tournament.workspace_id == workspace_id)
    return query.subquery("players_by_discipline")


def _effective_rows_subq(
    *,
    workspace_id: int | None = None,
    rule_ids: list[int] | None = None,
    user_ids: list[int] | None = None,
    name: str = "effective_achievement_rows",
) -> sa.Subquery:
    return build_effective_achievement_rows_subquery(
        workspace_id=workspace_id,
        achievement_rule_ids=rule_ids,
        user_ids=user_ids,
        name=name,
    )


def get_rarity_subq(
    workspace_id: int | None = None,
    rule_id: int | None = None,
    *,
    merge_slugs: bool = False,
) -> sa.Subquery:
    """Rarity = distinct users earned / players of the rule's discipline (optionally per workspace).

    ``merge_slugs`` is the cross-workspace view: every workspace carries its own
    copy of a rule under the same slug, so the earners of all enabled copies *of the
    same discipline* are pooled and each copy reports the (discipline, slug) rarity.
    """
    players = _players_by_discipline(workspace_id)
    effective_rows = _effective_rows_subq(
        workspace_id=workspace_id,
        rule_ids=[rule_id] if rule_id is not None else None,
        name="rarity_effective_rows",
    )
    rarity = (sa.func.count(sa.distinct(effective_rows.c.user_id)) / sa.func.nullif(players.c.players, 0)).label(
        "rarity"
    )
    earned = (
        sa.select(AchievementRule.discipline, AchievementRule.slug, effective_rows.c.achievement_rule_id, rarity)
        .select_from(effective_rows)
        .join(AchievementRule, AchievementRule.id == effective_rows.c.achievement_rule_id)
        .join(players, players.c.discipline == AchievementRule.discipline)
    )

    if not merge_slugs:
        return earned.group_by(
            AchievementRule.discipline, AchievementRule.slug, effective_rows.c.achievement_rule_id, players.c.players
        ).subquery()

    by_slug = (
        sa.select(AchievementRule.discipline, AchievementRule.slug, rarity)
        .select_from(effective_rows)
        .join(AchievementRule, AchievementRule.id == effective_rows.c.achievement_rule_id)
        .join(players, players.c.discipline == AchievementRule.discipline)
        .where(AchievementRule.enabled.is_(True))
        .group_by(AchievementRule.discipline, AchievementRule.slug, players.c.players)
        .subquery("rarity_by_slug")
    )
    return (
        sa.select(AchievementRule.id.label("achievement_rule_id"), by_slug.c.rarity)
        .select_from(AchievementRule)
        .join(
            by_slug,
            sa.and_(by_slug.c.discipline == AchievementRule.discipline, by_slug.c.slug == AchievementRule.slug),
        )
        .subquery()
    )


def _slug_representatives() -> sa.Select:
    """One enabled rule per (discipline, slug) (the oldest outside the hidden workspaces) — the cross-workspace
    catalogue entry."""
    return (
        sa.select(sa.func.min(AchievementRule.id))
        .where(AchievementRule.enabled.is_(True), community_scope(AchievementRule.workspace_id, None))
        .group_by(AchievementRule.discipline, AchievementRule.slug)
    )


def _pooled_copies(rule_ids: list[int]) -> sa.ColumnElement[bool]:
    """The enabled copies whose earners the cross-workspace view counts: those outside the hidden workspaces, and the
    ``rule_ids`` shown themselves (a hidden workspace's member may open its rule)."""
    return sa.and_(
        AchievementRule.enabled.is_(True),
        sa.or_(AchievementRule.id.in_(rule_ids), community_scope(AchievementRule.workspace_id, None)),
    )


def rule_entity(in_entities: list[str], child: typing.Any | None = None) -> list[_AbstractLoad]:
    """Loading options for AchievementRule relationships."""
    entities = []
    if "entity" in in_entities:
        entities.append(utils.join_entity(child, AchievementRule.entity))
    return entities


class AchievementQueries:
    """Achievement-rule reads: rarity aggregates, per-user effective rows, and the
    tournament/match hydration the flows need to render links."""

    async def get(
        self,
        session: AsyncSession,
        id: int,
        entities: list[str],
        workspace_id: int | None = None,
        *,
        merge_slugs: bool = False,
    ) -> tuple[AchievementRule, float | None] | None:
        """Retrieve a single achievement rule by ID with rarity.

        ``merge_slugs`` reports the slug's pooled rarity and ``workspace_id`` the workspace's own, both from the
        cached map the catalogue reads. With neither, the rule's own earners are divided by the game's players
        everywhere: no map holds that number, so it is computed for the one rule.
        """
        query = (
            sa.select(AchievementRule)
            .options(*rule_entity(entities))
            .where(
                AchievementRule.id == id,
                AchievementRule.enabled.is_(True),
            )
        )
        if not merge_slugs and workspace_id is None:
            rarity_subq = get_rarity_subq(rule_id=id)
            result = await session.execute(
                query.add_columns(sa.cast(rarity_subq.c.rarity, sa.Float)).outerjoin(
                    rarity_subq, AchievementRule.id == rarity_subq.c.achievement_rule_id
                )
            )
            return result.first()

        # Read first: a miss runs the aggregate on this same session.
        rarity_map = await self._get_rarity_map(session, workspace_id=None if merge_slugs else workspace_id)
        if workspace_id is not None:
            query = query.where(AchievementRule.workspace_id == workspace_id)
        rule = await session.scalar(query)
        return None if rule is None else (rule, rarity_map.get(id))

    async def get_all(
        self,
        session: AsyncSession,
        params: pagination.PaginationSortParams,
        workspace_id: int | None = None,
        discipline: str | None = None,
    ) -> tuple[typing.Sequence[tuple[AchievementRule, float]], int]:
        """Paginated list of achievement rules with rarity.

        Without a workspace (the cross-workspace view) rules are deduplicated by
        (discipline, slug): one representative per key, carrying the pooled rarity.
        ``discipline`` narrows either view to one game. Rarity comes from the cached per-workspace map
        (``_get_rarity_map``), joined back in so that SQL still sorts and paginates by it.
        """
        merge_slugs = not workspace_id
        # Read first: a miss runs the aggregate on this same session.
        rarity_map = await self._get_rarity_map(session, workspace_id=workspace_id or None)
        filters = [AchievementRule.enabled.is_(True)]
        if workspace_id:
            filters.append(AchievementRule.workspace_id == workspace_id)
        if discipline is not None:
            # Pooling stays per (discipline, slug): the representatives and the rarity are grouped by both, so
            # narrowing to one game drops the other games' groups whole and never re-pools what is left.
            filters.append(AchievementRule.discipline == discipline)

        count_query = sa.select(sa.func.count(AchievementRule.id)).where(*filters)
        if merge_slugs:
            count_query = count_query.where(AchievementRule.id.in_(_slug_representatives()))

        rarities = (
            sa.func.unnest(
                sa.literal(list(rarity_map), ARRAY(sa.BigInteger)),
                sa.literal(list(rarity_map.values()), ARRAY(sa.Float)),
            )
            .table_valued(sa.column("achievement_rule_id", sa.BigInteger), sa.column("rarity", sa.Float))
            .render_derived(name="rule_rarity")
        )
        query = (
            sa.select(AchievementRule, rarities.c.rarity.label("rarity"))
            .options(*rule_entity(params.entities))
            .outerjoin(rarities, AchievementRule.id == rarities.c.achievement_rule_id)
            .where(*filters)
        )
        if merge_slugs:
            query = query.where(AchievementRule.id.in_(_slug_representatives()))

        query = params.apply_pagination_sort(query)
        count = await session.execute(count_query)
        results = await session.execute(query)
        return results.all(), count.scalar()

    @versioned(
        generations=RARITY_GENERATIONS,
        ttl=config.settings.records_cache_ttl,
        key=_RARITY_MAP_CACHE_KEY,
        lock=True,
    )
    async def _get_rarity_map(
        self,
        session: AsyncSession,
        *,
        workspace_id: int | None = None,
    ) -> dict[int, float]:
        """Rarity per achievement rule for a workspace: ``{rule_id: rarity}``.

        This is the expensive, profile-independent aggregate (UNION ALL + correlated
        EXISTS + GROUP BY over the *whole* workspace history, plus the player-count
        denominator). It does not depend on whose profile is being viewed, so it is
        cached per ``workspace_id`` until something it counts changes, instead of being
        recomputed on every "Achievements" tab open.
        """
        rarity_subq = get_rarity_subq(workspace_id=workspace_id, merge_slugs=workspace_id is None)
        result = await session.execute(sa.select(rarity_subq.c.achievement_rule_id, rarity_subq.c.rarity))
        return {rule_id: float(rarity) for rule_id, rarity in result.all() if rarity is not None}

    async def get_all_rules_with_rarity(
        self,
        session: AsyncSession,
        workspace_id: int | None = None,
        discipline: str | None = None,
    ) -> typing.Sequence[tuple[AchievementRule, float | None]]:
        """All enabled rules with rarity, unpaginated — used to derive locked achievements.

        Rarity comes from the cached per-workspace map (``_get_rarity_map``); only the
        cheap enabled-rules lookup runs per call.
        """
        rarity_map = await self._get_rarity_map(session, workspace_id=workspace_id)

        query = (
            sa.select(AchievementRule)
            .where(AchievementRule.enabled.is_(True), community_scope(AchievementRule.workspace_id, workspace_id))
            .order_by(AchievementRule.id)
        )
        if discipline is not None:
            query = query.where(AchievementRule.discipline == discipline)

        rules = (await session.execute(query)).scalars().all()
        return [(rule, rarity_map.get(rule.id)) for rule in rules]

    async def get_count_users(
        self,
        session: AsyncSession,
        rule_ids: list[int],
    ) -> dict[int, int]:
        """Count distinct users per achievement rule."""
        if not rule_ids:
            return {}

        effective_rows = _effective_rows_subq(
            rule_ids=rule_ids,
            name="count_effective_rows",
        )
        query = (
            sa.select(
                effective_rows.c.achievement_rule_id,
                sa.func.count(sa.distinct(effective_rows.c.user_id)).label("count"),
            )
            .where(earned_in_sight(effective_rows))
            .group_by(effective_rows.c.achievement_rule_id)
        )
        results = await session.execute(query)
        return {row[0]: row[1] for row in results.all()}

    async def get_count_users_by_slug(
        self,
        session: AsyncSession,
        rules: typing.Sequence[AchievementRule],
    ) -> dict[tuple[str, str], int]:
        """Count distinct users per ``(discipline, slug)`` of ``rules``, pooled over the enabled copies
        (:func:`_pooled_copies`)."""
        if not rules:
            return {}
        keys = [(rule.discipline, rule.slug) for rule in rules]

        rule_ids = list(
            (
                await session.execute(
                    sa.select(AchievementRule.id).where(
                        sa.tuple_(AchievementRule.discipline, AchievementRule.slug).in_(keys),
                        _pooled_copies([rule.id for rule in rules]),
                    )
                )
            ).scalars()
        )
        if not rule_ids:
            return {}

        effective_rows = _effective_rows_subq(rule_ids=rule_ids, name="slug_count_effective_rows")
        query = (
            sa.select(
                AchievementRule.discipline,
                AchievementRule.slug,
                sa.func.count(sa.distinct(effective_rows.c.user_id)),
            )
            .select_from(effective_rows)
            .join(AchievementRule, AchievementRule.id == effective_rows.c.achievement_rule_id)
            .where(earned_in_sight(effective_rows))
            .group_by(AchievementRule.discipline, AchievementRule.slug)
        )
        results = await session.execute(query)
        return {(discipline, slug): count for discipline, slug, count in results.all()}

    async def get_users_for_rule(
        self,
        session: AsyncSession,
        rule_id: int,
        params: pagination.PaginationParams,
        *,
        merge_slugs: bool = False,
    ) -> tuple[list[tuple[models.User, int, int | None, int | None]], int]:
        """Paginated list of users who earned a specific achievement.

        ``merge_slugs`` pools the earners of the enabled copies of the rule's (discipline, slug)
        (:func:`_pooled_copies`).
        """
        rule_ids = [rule_id]
        if merge_slugs:
            own = sa.orm.aliased(AchievementRule)
            copies = (
                sa.select(AchievementRule.id)
                .join(
                    own,
                    sa.and_(
                        own.id == rule_id,
                        own.slug == AchievementRule.slug,
                        own.discipline == AchievementRule.discipline,
                    ),
                )
                .where(_pooled_copies([rule_id]))
            )
            # Never empty: an empty id list would read as "no rule filter".
            rule_ids = list((await session.execute(copies)).scalars()) or rule_ids
        effective_rows = _effective_rows_subq(rule_ids=rule_ids, name="rule_users_effective_rows")

        total_query = sa.select(sa.func.count(sa.distinct(effective_rows.c.user_id))).where(
            earned_in_sight(effective_rows)
        )

        query = (
            sa.select(
                models.User,
                sa.func.count().label("total"),
                sa.func.max(effective_rows.c.tournament_id).label("last_tournament_id"),
                sa.func.max(effective_rows.c.match_id).label("last_match_id"),
            )
            .select_from(effective_rows)
            .join(models.User, models.User.id == effective_rows.c.user_id)
            .where(earned_in_sight(effective_rows))
            .group_by(models.User.id)
            .order_by(sa.desc(sa.text("total")))
        )
        query = params.apply_pagination(query)

        results = await session.execute(query)
        total = await session.scalar(total_query)
        return [(r[0], r[1], r[2], r[3]) for r in results], total or 0

    async def get_user_results(
        self,
        session: AsyncSession,
        user: models.User,
        workspace_id: int | None = None,
        tournament_id: int | None = None,
        without_tournament: bool = False,
        discipline: str | None = None,
    ) -> list[UserAchievementRow]:
        """Retrieve all effective achievement results for a user, with rarity.

        Rarity comes from the cached per-workspace map (``_get_rarity_map``), never an inline aggregate over every
        player's rows: only the user's own effective rows are read per call.
        """
        effective_rows = _effective_rows_subq(
            workspace_id=workspace_id,
            user_ids=[user.id],
            name="user_effective_rows",
        )
        rarity_map = await self._get_rarity_map(session, workspace_id=workspace_id)

        query = (
            sa.select(
                AchievementRule,
                effective_rows.c.tournament_id,
                effective_rows.c.match_id,
                effective_rows.c.qualified_at,
            )
            .select_from(effective_rows)
            .join(AchievementRule, AchievementRule.id == effective_rows.c.achievement_rule_id)
            .where(
                AchievementRule.enabled.is_(True),
                community_scope(AchievementRule.workspace_id, workspace_id, tournament_id),
            )
        )

        # One tournament is gated by itself; the rest leave hidden ones out.
        query = query.where(
            effective_rows.c.tournament_id == tournament_id
            if tournament_id is not None
            else earned_in_sight(effective_rows)
        )

        if without_tournament:
            query = query.where(effective_rows.c.tournament_id.is_(None))

        if discipline is not None:
            query = query.where(AchievementRule.discipline == discipline)

        results = await session.execute(query)
        rows = [
            UserAchievementRow(
                rule=row[0],
                tournament_id=row[1],
                match_id=row[2],
                qualified_at=row[3],
                rarity=rarity_map.get(row[0].id),
            )
            for row in results.all()
        ]
        # The SQL order this replaces: rarity ASC (NULLS LAST), then rule id.
        rows.sort(key=lambda r: (r.rarity is None, r.rarity or 0.0, r.rule.id))
        return rows

    async def get_tournaments_bulk(
        self,
        session: AsyncSession,
        tournament_ids: typing.Sequence[int],
    ) -> typing.Sequence[models.Tournament]:
        if not tournament_ids:
            return []
        query = sa.select(models.Tournament).where(models.Tournament.id.in_(tournament_ids))
        result = await session.execute(query)
        return list(result.unique().scalars().all())

    async def get_matches_bulk(
        self,
        session: AsyncSession,
        match_ids: typing.Sequence[int],
    ) -> typing.Sequence[MatchReadContext]:
        return list((await get_match_reads(session, match_ids=match_ids)).values())


queries = AchievementQueries()
