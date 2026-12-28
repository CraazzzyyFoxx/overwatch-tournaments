"""Broadcast styles, the style each tournament renders, and the files styles draw (``stream.cast_*``)."""

from __future__ import annotations

from collections.abc import Collection, Sequence
from typing import NamedTuple

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.repository.base import BaseRepository
from shared.services.tournament.visibility import visible_tournaments_predicate

__all__ = ("CastAssetRepository", "CastStyleRepository", "EffectiveStyle")


class EffectiveStyle(NamedTuple):
    """A community's style, or a theme as it is: never both."""

    id: int | None
    revision: int | None
    theme: str | None


def _starts(tournament: type[models.Tournament]) -> sa.ColumnElement:
    """A tournament without a date is still being prepared, so it comes after every dated one; ``id`` breaks ties."""
    return sa.func.coalesce(tournament.start_date, sa.literal_column("'infinity'::timestamptz"))


class CastStyleRepository(BaseRepository[models.CastStyle]):
    def __init__(self) -> None:
        super().__init__(models.CastStyle)

    async def effective(self, session: AsyncSession, tournament_id: int | None) -> EffectiveStyle | None:
        """The style or the theme a tournament renders; ``None`` is the platform's template.

        The tournament's own choice, else that of the nearest previous tournament of its workspace that has one. The
        own row sorts first by itself: no candidate is later than the tournament.
        """
        if tournament_id is None:
            return None
        chosen = models.CastTournamentStyle
        candidate = sa.orm.aliased(models.Tournament)
        target = sa.orm.aliased(models.Tournament)
        stmt = (
            sa.select(models.CastStyle.id, models.CastStyle.revision, chosen.theme)
            .select_from(target)
            .join(candidate, candidate.workspace_id == target.workspace_id)
            .join(chosen, chosen.tournament_id == candidate.id)
            .outerjoin(models.CastStyle, models.CastStyle.id == chosen.style_id)
            .where(
                target.id == tournament_id,
                sa.tuple_(_starts(candidate), candidate.id) <= sa.tuple_(_starts(target), target.id),
            )
            .order_by(_starts(candidate).desc(), candidate.id.desc())
            .limit(1)
        )
        row = (await session.execute(stmt)).first()
        return None if row is None or (row.id is None and row.theme is None) else EffectiveStyle(*row)

    async def on_air_tournament_id(
        self, session: AsyncSession, workspace_id: int, *, public: bool = False
    ) -> int | None:
        """The tournament the workspace's broadcast is set to; ``public`` leaves out one an anonymous viewer may not
        see."""
        stmt = sa.select(models.CastState.tournament_id).where(models.CastState.workspace_id == workspace_id)
        if public:
            stmt = stmt.join(models.Tournament, models.Tournament.id == models.CastState.tournament_id).where(
                visible_tournaments_predicate(None)
            )
        return await session.scalar(stmt)

    async def choice(self, session: AsyncSession, tournament_id: int) -> tuple[int | None, str | None] | None:
        """The tournament's own row as ``(style_id, theme)``: both ``None`` is the template, ``None`` no row."""
        chosen = models.CastTournamentStyle
        stmt = sa.select(chosen.style_id, chosen.theme).where(chosen.tournament_id == tournament_id)
        row = (await session.execute(stmt)).first()
        return None if row is None else (row.style_id, row.theme)

    async def choose(
        self, session: AsyncSession, tournament_id: int, *, style_id: int | None, theme: str | None
    ) -> None:
        """Make a style or a theme (neither: the template) the tournament's own choice."""
        stmt = pg_insert(models.CastTournamentStyle).values(tournament_id=tournament_id, style_id=style_id, theme=theme)
        await session.execute(
            stmt.on_conflict_do_update(
                index_elements=["tournament_id"],
                set_={
                    "style_id": stmt.excluded.style_id,
                    "theme": stmt.excluded.theme,
                    "updated_at": sa.func.now(),
                },
            )
        )

    async def clear_choice(self, session: AsyncSession, tournament_id: int) -> None:
        await session.execute(
            sa.delete(models.CastTournamentStyle).where(models.CastTournamentStyle.tournament_id == tournament_id)
        )

    async def list_for_workspace(self, session: AsyncSession, workspace_id: int) -> Sequence[models.CastStyle]:
        """Last changed first, without the documents."""
        stmt = (
            self.select()
            .where(models.CastStyle.workspace_id == workspace_id)
            .options(sa.orm.defer(models.CastStyle.document, raiseload=True))
            .order_by(
                sa.func.coalesce(models.CastStyle.updated_at, models.CastStyle.created_at).desc(),
                models.CastStyle.id.desc(),
            )
        )
        return (await session.scalars(stmt)).all()

    async def list_documents(self, session: AsyncSession, workspace_id: int) -> Sequence[tuple[str, dict]]:
        """``(name, document)`` of every style of the workspace."""
        stmt = (
            sa.select(models.CastStyle.name, models.CastStyle.document)
            .where(models.CastStyle.workspace_id == workspace_id)
            .order_by(models.CastStyle.name, models.CastStyle.id)
        )
        return [(name, document) for name, document in (await session.execute(stmt)).all()]

    async def tournaments_by_style(self, session: AsyncSession, workspace_id: int) -> dict[int, list[tuple[int, str]]]:
        """``{style id: [(tournament id, name)]}`` of every explicit choice in the workspace, newest tournament first."""
        chosen = models.CastTournamentStyle
        tournament = models.Tournament
        stmt = (
            sa.select(chosen.style_id, tournament.id, tournament.name)
            .join(tournament, tournament.id == chosen.tournament_id)
            .where(tournament.workspace_id == workspace_id, chosen.style_id.is_not(None))
            .order_by(_starts(tournament).desc(), tournament.id.desc())
        )
        result: dict[int, list[tuple[int, str]]] = {}
        for style_id, tournament_id, name in (await session.execute(stmt)).all():
            result.setdefault(style_id, []).append((tournament_id, name))
        return result


class CastAssetRepository(BaseRepository[models.CastAsset]):
    def __init__(self) -> None:
        super().__init__(models.CastAsset)

    async def list_for_workspace(
        self,
        session: AsyncSession,
        workspace_id: int,
        ids: Collection[int] | None = None,
        *,
        keep: bool = False,
    ) -> Sequence[models.CastAsset]:
        """The workspace's files, newest first; ``ids`` narrows them and drops any that is not the workspace's.

        ``keep`` holds off their deletion until the caller commits.
        """
        stmt = self.select().where(models.CastAsset.workspace_id == workspace_id).order_by(models.CastAsset.id.desc())
        if ids is not None:
            stmt = stmt.where(models.CastAsset.id.in_(ids))
        if keep:
            stmt = stmt.with_for_update(read=True, key_share=True)
        return (await session.scalars(stmt)).all()

    async def get_by_digest(self, session: AsyncSession, workspace_id: int, digest: str) -> models.CastAsset | None:
        """The workspace's file whose key starts with ``digest`` (``cast/{workspace}/{content hash}-``)."""
        return await session.scalar(
            self.select()
            .where(models.CastAsset.workspace_id == workspace_id, models.CastAsset.key.startswith(digest))
            .limit(1)
        )

    async def lock_storage(self, session: AsyncSession, workspace_id: int) -> None:
        """Serialize adding files to the workspace until the caller commits, so two uploads cannot share the last room."""
        await session.execute(sa.select(sa.func.pg_advisory_xact_lock(sa.func.hashtext(f"cast:assets:{workspace_id}"))))

    async def used_bytes(self, session: AsyncSession, workspace_id: int) -> int:
        stmt = sa.select(sa.func.coalesce(sa.func.sum(models.CastAsset.size_bytes), 0)).where(
            models.CastAsset.workspace_id == workspace_id
        )
        return int(await session.scalar(stmt) or 0)
