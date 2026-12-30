"""Title and place odds of a tournament's teams, computed by analytics-service."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

__all__ = ("OddsState", "TeamOdds", "TournamentOdds")

OddsState = Literal["none", "hidden", "waiting", "live", "finished"]


class TeamOdds(BaseModel):
    team_id: int
    #: The chance to win the tournament, 0 to 1; null once it is finished.
    title: float | None
    #: The same chance before the first series; null when none was stored for the team.
    title_start: float | None
    #: The 10th and the 90th percentile of the final place; null once it is finished.
    place_low: int | None
    place_high: int | None
    #: The place that is certain already, or the final one.
    place: int | None


class TournamentOdds(BaseModel):
    #: ``hidden`` while a prediction is open, ``waiting`` until the playoff teams are known, ``none`` without odds.
    state: OddsState
    #: Empty unless ``live`` or ``finished``.
    teams: list[TeamOdds]
    updated_at: datetime | None
