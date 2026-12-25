from datetime import datetime
from typing import Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field

__all__ = (
    "SearchAccount",
    "SearchGroup",
    "SearchPlayer",
    "SearchRead",
    "SearchRow",
    "SearchTeam",
    "SearchTeamTournament",
    "SearchTournament",
    "SearchTournamentWorkspace",
    "SearchWorkspace",
)

RowType = TypeVar("RowType", bound=BaseModel)

# Every field is always serialized: the frontend types have no optional keys.
_ALL_KEYS = ConfigDict(json_schema_serialization_defaults_required=True)


class SearchAccount(BaseModel):
    provider: str
    handle: str


class SearchRow(BaseModel):
    id: int
    name: str
    #: ``name`` cut into pieces: every second one is what the query found, the first may be empty.
    parts: list[str]


class SearchPlayer(SearchRow):
    avatar_url: str | None
    #: Finished tournaments, as the directory counts them; the community's own ones in a search inside a community.
    tournaments_count: int
    #: The public account the player was found by, when it was not their own nickname; ``parts`` are then its handle's.
    account: SearchAccount | None


class SearchTournamentWorkspace(BaseModel):
    name: str
    icon_url: str | None


class SearchTournament(SearchRow):
    slug: str
    logo_url: str | None
    cover_image_url: str | None
    start_date: datetime | None
    end_date: datetime | None
    workspace: SearchTournamentWorkspace


class SearchTeamTournament(BaseModel):
    slug: str
    name: str
    start_date: datetime | None
    end_date: datetime | None


class SearchTeam(SearchRow):
    image_url: str | None
    tournament: SearchTeamTournament


class SearchWorkspace(SearchRow):
    slug: str
    icon_url: str | None
    tournaments_count: int


class SearchGroup(BaseModel, Generic[RowType]):
    model_config = _ALL_KEYS

    #: How close the closest row is, lower is closer: 0 the whole name, 10 its beginning, 20 its words, 30 inside it.
    #: The units say which reading of the query matched: 0 as typed, then the other keyboard layout, then by ear.
    rank: int = 0
    #: How many were found; ``results`` are the closest of them.
    total: int = 0
    results: list[RowType] = Field(default_factory=list)


class SearchRead(BaseModel):
    model_config = _ALL_KEYS

    #: Nothing answers the query, ``players`` are nicknames that look like it.
    similar: bool = False
    players: SearchGroup[SearchPlayer] = Field(default_factory=SearchGroup[SearchPlayer])
    tournaments: SearchGroup[SearchTournament] = Field(default_factory=SearchGroup[SearchTournament])
    #: Teams with a name of their own; a team called by its captain's nickname is not listed.
    teams: SearchGroup[SearchTeam] = Field(default_factory=SearchGroup[SearchTeam])
    #: Empty in a search inside a community.
    workspaces: SearchGroup[SearchWorkspace] = Field(default_factory=SearchGroup[SearchWorkspace])
