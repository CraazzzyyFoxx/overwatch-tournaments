"""Data access for the annual recap: season snapshots, the per-account notice ledger and opt-in cards."""

from __future__ import annotations

import secrets
from datetime import date
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models


class RecapRepository:
    async def season(self, session: AsyncSession, year: int) -> models.RecapSeason | None:
        return await session.scalar(sa.select(models.RecapSeason).where(models.RecapSeason.year == year))

    async def save_season(
        self, session: AsyncSession, *, year: int, built_on: date, scopes: dict[str, Any], profiles: dict[int, Any]
    ) -> bool:
        """Replace the season and its players' stories; ``False`` once a build after the year's end sealed it."""
        values = {"built_on": built_on, "scopes": scopes}
        stmt = (
            insert(models.RecapSeason)
            .values(year=year, **values)
            .on_conflict_do_update(
                index_elements=[models.RecapSeason.year],
                set_=values,
                where=models.RecapSeason.built_on <= date(year, 12, 31),
            )
            .returning(models.RecapSeason.year)
        )
        if await session.scalar(stmt) is None:
            return False
        await session.execute(sa.delete(models.RecapProfile).where(models.RecapProfile.year == year))
        if profiles:
            await session.execute(
                sa.insert(models.RecapProfile),
                [{"player_id": pid, "year": year, "stories": stories} for pid, stories in profiles.items()],
            )
        return True

    async def claim_invitations(self, session: AsyncSession, year: int) -> list[int]:
        """Accounts not yet told about this season whose active player has an all-communities story.

        A single ``INSERT .. ON CONFLICT DO NOTHING``: concurrent ticks cannot both claim an account.
        """
        Invitation, Profile = models.RecapInvitation, models.RecapProfile
        claim = (
            insert(Invitation)
            .from_select(
                ["owner_id", "year"],
                sa.select(models.AuthUser.id, sa.literal(year))
                .select_from(Profile)
                .join(models.User, models.User.id == Profile.player_id)
                .join(models.AuthUser, models.AuthUser.id == models.User.auth_user_id)
                .where(
                    Profile.year == year,
                    Profile.stories.has_key("all"),
                    models.AuthUser.is_active,
                    ~sa.exists().where(Invitation.owner_id == models.AuthUser.id, Invitation.year == year),
                ),
            )
            .on_conflict_do_nothing()
            .returning(Invitation.owner_id)
        )
        return list((await session.scalars(claim)).all())

    async def claim_announcement(self, session: AsyncSession, year: int, built_on: date) -> bool:
        """Mark the season announced, once: only today's build of an open season with a public aggregate."""
        claim = (
            sa.update(models.RecapSeason)
            .where(
                models.RecapSeason.year == year,
                models.RecapSeason.built_on == built_on,
                models.RecapSeason.scopes["all"].is_not(None),
                models.RecapSeason.announced.is_(False),
            )
            .values(announced=True)
            .returning(models.RecapSeason.year)
        )
        return await session.scalar(claim) is not None

    async def publish_share(
        self,
        session: AsyncSession,
        *,
        owner_id: int,
        year: int,
        scope: str,
        kind: str,
        player_id: int,
        card: dict[str, Any],
    ) -> str:
        """The card's public token. Double taps keep the original snapshot; a relinked account gets a new URL."""
        Share = models.RecapShare
        key = {"owner_id": owner_id, "year": year, "scope": scope, "kind": kind}
        stmt = insert(Share).values(**key, player_id=player_id, token=secrets.token_urlsafe(24), card=card)
        stmt = stmt.on_conflict_do_update(
            index_elements=list(key),
            set_={"player_id": player_id, "card": card, "token": stmt.excluded.token},
            where=Share.player_id != player_id,
        )
        token = await session.scalar(stmt.returning(Share.token))
        if token:
            return token
        return (await session.execute(sa.select(Share.token).filter_by(**key))).scalar_one()

    async def revoke_share(self, session: AsyncSession, *, owner_id: int, year: int, scope: str, kind: str) -> bool:
        Share = models.RecapShare
        stmt = (
            sa.delete(Share)
            .where(Share.owner_id == owner_id, Share.year == year, Share.scope == scope, Share.kind == kind)
            .returning(Share.year)
        )
        return await session.scalar(stmt) is not None
