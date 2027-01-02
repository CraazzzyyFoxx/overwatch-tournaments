"""What tells the sub-role a player plays: their hero time and the sub-roles organizers' rosters gave them."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Sequence
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.chrono import tournament_chrono_key
from shared.domain.player_sub_roles import workspace_sub_role_slug
from shared.repository.stats_queries import stat_value
from shared.services.tournament.visibility import community_tournament_ids_subquery
from src.services.discipline_queries import DisciplineQueries

__all__ = ("SubRoleQueries",)


class SubRoleQueries(DisciplineQueries):
    """Both reads cover the tournaments since ``since`` that anyone may see, in every workspace."""

    async def hero_seconds(
        self, session: AsyncSession, user_ids: Sequence[int], *, roles: Collection[str], since: datetime
    ) -> dict[tuple[int, str], dict[str, float]]:
        """``{(player, role): {hero slug: seconds}}``; the role is the played hero's class, not the roster's."""
        lines = self._lines
        hero = models.CatalogEntity
        role = hero.attrs["class"].astext
        seconds = sa.func.sum(
            stat_value(lines.c["values"], enums.LogStatsName.HeroTimePlayed, discipline=self.discipline)
        )
        rows = await session.execute(
            sa.select(lines.c.player_id, role, hero.slug, seconds)
            .join(hero, hero.id == lines.c.entity_id)
            .join(models.Tournament, models.Tournament.id == lines.c.tournament_id)
            .where(
                lines.c.player_id.in_(user_ids),
                role.in_(roles),
                tournament_chrono_key()[0] >= since,
                models.Tournament.id.in_(community_tournament_ids_subquery(None)),
            )
            .group_by(lines.c.player_id, role, hero.slug)
            .having(seconds.is_not(None))
        )
        found: dict[tuple[int, str], dict[str, float]] = defaultdict(dict)
        for user_id, code, slug, spent in rows:
            found[user_id, code][slug] = spent
        return found

    async def organizer_labels(
        self, session: AsyncSession, user_ids: Sequence[int], *, roles: Collection[str], since: datetime
    ) -> dict[tuple[int, str], str]:
        """``{(player, role): slug}``: the newest sub-role a roster gave the player on that role."""
        player = models.Player
        chrono = tournament_chrono_key()
        rows = await session.execute(
            sa.select(models.WorkspaceMember.player_id, player.role, player.sub_role)
            .select_from(player)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == player.workspace_member_id)
            .join(models.Tournament, models.Tournament.id == player.tournament_id)
            .where(
                models.WorkspaceMember.player_id.in_(user_ids),
                player.sub_role.is_not(None),
                player.role.in_(roles),
                models.Tournament.discipline == self.discipline,
                chrono[0] >= since,
                models.Tournament.id.in_(community_tournament_ids_subquery(None)),
            )
            .order_by(*(key.desc() for key in chrono), player.id.desc())
        )
        newest: dict[tuple[int, str], str] = {}
        for user_id, role, code in rows:
            newest.setdefault((user_id, role), workspace_sub_role_slug(role, code))
        return newest
