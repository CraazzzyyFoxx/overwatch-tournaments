"""The title odds as the public may see them: analytics-service computes and stores them, this service serves them because
it owns the rule for when predictions are open."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.domain.title_odds import standing_steps, uncounted
from shared.repository import AnalyticsTournamentOddsRepository
from shared.services.stage_encounters import load_results
from src.domain.odds import OddsPoint, closed, turning_point
from src.schemas.odds import OddsState, OddsStep, OddsTurningPoint, TeamOdds, TournamentOdds
from src.services.prediction import final_places, prediction_service

__all__ = ("OddsService", "odds_service")


def _without_numbers(state: OddsState) -> TournamentOdds:
    return TournamentOdds(state=state, teams=[], updated_at=None, steps=[], turning_point=None)


class OddsService:
    def __init__(self, *, repo: AnalyticsTournamentOddsRepository = AnalyticsTournamentOddsRepository()) -> None:
        self.repo = repo

    async def read(self, session: AsyncSession, tournament_id: int) -> TournamentOdds:
        """The odds of an existing tournament; no number while either prediction is open, whoever asks. ``session`` must
        read one snapshot."""
        row = await self.repo.get(session, tournament_id)
        if await prediction_service.is_open(session, tournament_id):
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
            champions = [team.team_id for team in teams if team.place == 1]
            history = await self._history(session, row, champion_id=champions[0] if len(champions) == 1 else None)
            # Odds that waited for the playoff teams until after the first result have no start, only their line.
            if not teams or not (start or len(history["steps"]) > 1):
                return _without_numbers("none")
            return TournamentOdds(state="finished", teams=teams, updated_at=row.computed_at, **history)
        if row.status == "failed":
            return _without_numbers("none")
        if row.status == "waiting":
            return _without_numbers("waiting")
        return TournamentOdds(
            state="live",
            teams=[TeamOdds(**team, title_start=start.get(str(team["team_id"]))) for team in row.teams],
            updated_at=row.computed_at,
            **await self._history(session, row),
        )

    async def _history(
        self, session: AsyncSession, row: models.AnalyticsTournamentOdds, *, champion_id: int | None = None
    ) -> dict[str, Any]:
        """The chances step by step and the series that turned them, for a reader who may see numbers.

        A correction made after the finish, or not computed yet, hides the steps it made wrong.
        """
        steps = await self.repo.steps(session, row.tournament_id)
        if not steps:
            return {"steps": [], "turning_point": None}
        results = await load_results(session, row.tournament_id)
        standing = standing_steps(steps, results)
        points = [OddsPoint(row.start)] if row.start else []
        points += [OddsPoint(step.title, step.results) for step in standing]
        if champion_id is not None and points:
            points = closed(points, champion_id, uncounted(standing, results))
        turn = turning_point(points)
        return {
            "steps": [
                OddsStep(encounter_ids=[result["encounter_id"] for result in point.results], title=point.title)
                for point in points
            ],
            "turning_point": OddsTurningPoint.model_validate(turn) if turn else None,
        }


odds_service = OddsService()
