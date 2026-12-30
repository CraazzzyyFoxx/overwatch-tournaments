"""The title odds as the public may see them: analytics-service computes and stores them, this service serves them because
it owns the rule for when predictions are open."""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.repository import AnalyticsTournamentOddsRepository
from src.schemas.odds import OddsState, TeamOdds, TournamentOdds
from src.services.prediction import final_places, prediction_service

__all__ = ("OddsService", "odds_service")


def _without_numbers(state: OddsState) -> TournamentOdds:
    return TournamentOdds(state=state, teams=[], updated_at=None)


class OddsService:
    def __init__(self, *, repo: AnalyticsTournamentOddsRepository = AnalyticsTournamentOddsRepository()) -> None:
        self.repo = repo

    async def read(self, session: AsyncSession, tournament_id: int) -> TournamentOdds:
        """The odds of an existing tournament; no number while either prediction is open, whoever asks."""
        # Read before the check: odds stored after it could belong to a prediction that opened meanwhile.
        row = await self.repo.get(session, tournament_id)
        for round_number in (1, 2):
            if await prediction_service.open_team_count(session, tournament_id, round_number) is not None:
                return _without_numbers("hidden")
        if row is None or row.status == "unsupported":
            return _without_numbers("none")
        start = row.start or {}
        tournament = models.Tournament
        if await session.scalar(sa.select(tournament.is_finished).where(tournament.id == tournament_id)):
            # Whatever the last run said: a playoff nobody wired is not waited for any more, and a failed run leaves the
            # start as it was.
            places = final_places(tournament.id == tournament_id)
            rows = await session.execute(
                sa.select(places.c.team_id, places.c.place).order_by(places.c.place, places.c.team_id)
            )
            teams = [
                TeamOdds(
                    team_id=team_id,
                    title=None,
                    title_start=start.get(str(team_id)),
                    place_low=None,
                    place_high=None,
                    place=place,
                )
                for team_id, place in rows
            ]
            if not start or not teams:
                return _without_numbers("none")
            return TournamentOdds(state="finished", teams=teams, updated_at=row.computed_at)
        if row.status == "failed":
            return _without_numbers("none")
        if row.status == "waiting":
            return _without_numbers("waiting")
        return TournamentOdds(
            state="live",
            teams=[TeamOdds(**team, title_start=start.get(str(team["team_id"]))) for team in row.teams],
            updated_at=row.computed_at,
        )


odds_service = OddsService()
