from collections.abc import Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.repository import TournamentSponsorRepository
from shared.services.realtime import Resource, Scope, emit
from src import schemas


class TournamentSponsorService:
    def __init__(self, *, sponsor_repo: TournamentSponsorRepository = TournamentSponsorRepository()) -> None:
        self.sponsor_repo = sponsor_repo

    async def list_sponsors_bulk(
        self, session: AsyncSession, tournament_ids: Sequence[int]
    ) -> dict[int, list[models.TournamentSponsor]]:
        return await self.sponsor_repo.list_for_tournaments(session, tournament_ids)

    async def _get(self, session: AsyncSession, sponsor_id: int) -> models.TournamentSponsor:
        sponsor = await self.sponsor_repo.get(session, sponsor_id)
        if sponsor is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tournament sponsor not found.")
        return sponsor

    async def create_sponsor(
        self, session: AsyncSession, data: schemas.TournamentSponsorCreate
    ) -> models.TournamentSponsor:
        sponsor = await self.sponsor_repo.create(session, models.TournamentSponsor(**data.model_dump(mode="json")))
        return await self._save(session, sponsor)

    async def update_sponsor(
        self, session: AsyncSession, sponsor_id: int, data: schemas.TournamentSponsorUpdate
    ) -> models.TournamentSponsor:
        sponsor = await self._get(session, sponsor_id)
        for field, value in data.model_dump(mode="json", exclude_unset=True).items():
            setattr(sponsor, field, value)
        return await self._save(session, sponsor)

    async def set_logo(self, session: AsyncSession, sponsor_id: int, url: str | None) -> models.TournamentSponsor:
        """Point the sponsor at an uploaded logo, or at none. Only the logo subjects call this, after S3 answered."""
        sponsor = await self._get(session, sponsor_id)
        sponsor.logo_url = url
        return await self._save(session, sponsor)

    async def delete_sponsor(self, session: AsyncSession, sponsor_id: int) -> str | None:
        """The deleted sponsor's logo URL: its file is the caller's to remove."""
        sponsor = await self._get(session, sponsor_id)
        logo_url = sponsor.logo_url
        await _invalidate(session, sponsor.tournament_id)
        await self.sponsor_repo.delete(session, sponsor)
        await session.commit()
        return logo_url

    async def _save(self, session: AsyncSession, sponsor: models.TournamentSponsor) -> models.TournamentSponsor:
        await _invalidate(session, sponsor.tournament_id)
        await session.commit()
        await session.refresh(sponsor)
        return sponsor


async def _invalidate(session: AsyncSession, tournament_id: int) -> None:
    """``tournament.detail``: the public overview carries the sponsors and is cached under that generation."""
    await emit(session, scope=Scope.tournament(tournament_id), invalidates=[Resource.TOURNAMENT_DETAIL])


tournament_sponsor_service = TournamentSponsorService()
