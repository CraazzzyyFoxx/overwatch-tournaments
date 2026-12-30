"""Podium predictions: a tournament's own predictions, its table and the community's all-time one."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from shared.schemas.identity import PersonDisplayRead

__all__ = (
    "MyPrediction",
    "PredictionLeaderboardQueryParams",
    "PredictionPick",
    "PredictionShare",
    "PredictionState",
    "PredictionSummary",
    "PredictionWrite",
    "SecondPredictionState",
    "SecondPredictions",
    "TournamentPredictionRow",
    "TournamentPredictions",
    "WorkspacePredictionRow",
)

PredictionState = Literal["unavailable", "open", "closed", "finished"]
SecondPredictionState = Literal["expected", "open", "closed", "finished"]


class PredictionPick(BaseModel):
    place: int
    team_id: int
    #: Null until the tournament is ``finished``.
    points: int | None


class MyPrediction(BaseModel):
    picks: list[PredictionPick]
    #: The person's result in the tournament, ``rank`` too: over both of their predictions.
    points: int | None
    rank: int | None
    #: How many people the rank is out of.
    people: int | None


class PredictionShare(BaseModel):
    """How many people put this team on this place."""

    place: int
    team_id: int
    count: int


class PredictionSummary(BaseModel):
    #: How many places are predicted: min(3, teams); 0 while nothing can be.
    places: int
    team_ids: list[int]
    #: How many people made a prediction.
    total: int
    mine: MyPrediction | None
    #: Null while the predictions are ``open`` and the viewer has none of their own.
    shares: list[PredictionShare] | None


class SecondPredictions(PredictionSummary):
    #: ``expected``: they open once the group is over and the playoff teams are known.
    state: SecondPredictionState


class TournamentPredictions(PredictionSummary):
    state: PredictionState
    #: The predictions made between the group and the playoff; null when there are none to make or to show.
    second: SecondPredictions | None


class PredictionWrite(BaseModel):
    #: The team on the first place, then the second, then the third; exactly ``places`` of them.
    team_ids: list[int]
    #: 1 is the prediction made before the first match, 2 the one made before the playoff.
    round: Literal[1, 2] = 1


class PredictionLeaderboardQueryParams(BaseModel):
    page: int = Field(default=1, ge=1)
    per_page: int = Field(default=20, ge=1, le=100)


class TournamentPredictionRow(BaseModel):
    #: ``rank`` and ``points`` are null until the tournament is ``finished``; equal points share a rank.
    rank: int | None
    person: PersonDisplayRead
    points: int | None
    picks: list[PredictionPick]
    #: The second prediction; empty while it is open.
    second_picks: list[PredictionPick]


class WorkspacePredictionRow(BaseModel):
    rank: int
    person: PersonDisplayRead
    points: int
    tournaments: int
    #: How many times the champion was predicted.
    champions: int
