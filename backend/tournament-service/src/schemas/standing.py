from typing import Literal

from pydantic import BaseModel

from src.schemas import (
    BaseRead,
    EncounterSummaryRead,
    StageItemSummaryRead,
    StageSummaryRead,
    TeamRead,
    TournamentRead,
)

__all__ = (
    "StandingTeamData",
    "StandingTeamDataWithBuchholzTB",
    "StandingTeamDataWithRanking",
    "StandingRead",
)


class StandingTeamData(BaseModel):
    id: int
    wins: int
    draws: int
    loses: int
    points: float
    opponents: list[int]
    matches: int


class StandingTeamDataWithBuchholzTB(StandingTeamData):
    buchholz: float
    tb: int


class StandingTeamDataWithRanking(StandingTeamData):
    ranking: int | float


class StandingRead(BaseRead):
    tournament_id: int
    team_id: int
    stage_id: int | None = None
    stage_item_id: int | None = None
    position: int
    overall_position: int
    matches: int
    win: int
    draw: int
    lose: int
    points: float
    buchholz: float | None
    full_buchholz: float | None = None
    progressive_rounds: dict[str, float] | None = None
    tie_group: int | None = None
    tb: int | None
    score_differential: int | None = None
    #: The organizer fixed this row's ``position``; it holds regardless of results.
    is_pinned: bool = False
    #: Swiss with thresholds: the team is through / out and paired no more.
    swiss_status: Literal["qualified", "eliminated"] | None = None
    #: The Swiss rounds this team sat out, ascending. Byes recorded before rounds were tracked are left out.
    bye_rounds: list[int] = []
    ranking_context: dict[str, str | int | float | None] | None = None
    tb_metrics: dict[str, int | float | None] | None = None
    source_rule_profile: str | None = None
    tiebreak_order: list[str] | None = None

    team: TeamRead | None
    stage: StageSummaryRead | None
    stage_item: StageItemSummaryRead | None
    tournament: TournamentRead | None
    matches_history: list[EncounterSummaryRead]
