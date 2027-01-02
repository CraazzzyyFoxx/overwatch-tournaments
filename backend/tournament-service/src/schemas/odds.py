"""Title and place odds of a tournament's teams, computed by analytics-service."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

__all__ = ("OddsState", "OddsStep", "OddsTurningPoint", "TeamOdds", "TournamentOdds")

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


class OddsStep(BaseModel):
    #: The series confirmed since the step before, one or several; empty for the start, and where a pin, a seat or a
    #: setting moved the chances.
    encounter_ids: list[int]
    #: Team id -> its title chance, 0 to 1.
    title: dict[int, float]


class OddsTurningPoint(BaseModel):
    """The series that raised its winner's title chance the most."""

    model_config = ConfigDict(from_attributes=True)

    encounter_id: int
    #: The winner.
    team_id: int
    opponent_id: int
    team_score: float
    opponent_score: float
    #: The winner's title chance before and after the series, 0 to 1.
    before: float
    after: float


class TournamentOdds(BaseModel):
    #: ``hidden`` while a prediction is open, ``waiting`` until the playoff teams are known, ``none`` without odds.
    state: OddsState
    #: Empty unless ``live`` or ``finished``.
    teams: list[TeamOdds]
    updated_at: datetime | None
    #: The chances from the start to now, in order; ends with the champion once finished. Empty when none were kept.
    steps: list[OddsStep]
    turning_point: OddsTurningPoint | None
