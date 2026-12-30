"""The role a roster slot actually played, read from its heroes instead of the roster."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.enums import LogStatsName
from shared.repository.stats_queries import player_lines, stat_value

__all__ = ("ROLES", "load_played_roles")

#: The role axes of the Overwatch analytics frames, in column order (``tank_mu``, ``damage_mu``, ``support_mu``, ...).
ROLES: tuple[str, ...] = ("tank", "damage", "support")


async def load_played_roles(session: AsyncSession, tournament_ids: Sequence[int]) -> dict[int, str]:
    """``player.id`` -> the hero class with the most playtime over the tournament's logged maps (ties: role name).

    A slot that played no hero of a known class is absent: its caller keeps the roster role.
    """
    if not tournament_ids:
        return {}
    lines = player_lines(discipline="overwatch")
    hero_class = models.CatalogEntity.attrs["class"].astext
    seconds = sa.func.sum(stat_value(lines.c["values"], LogStatsName.HeroTimePlayed.value, discipline="overwatch"))
    query = (
        sa.select(models.Player.id, hero_class)
        .select_from(lines)
        .join(models.CatalogEntity, models.CatalogEntity.id == lines.c.entity_id)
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
            hero_class.in_(ROLES),
            models.Player.is_substitution.is_(False),
        )
        .group_by(models.Player.id, hero_class)
        .having(seconds > 0)
        .order_by(models.Player.id, seconds.desc(), hero_class)
        .ext(distinct_on(models.Player.id))
    )
    return dict((await session.execute(query)).tuples().all())
