from typing import Annotated

from pydantic import BaseModel, Field, HttpUrl, StringConstraints

from src.schemas import BaseRead

__all__ = (
    "TournamentSponsorCreate",
    "TournamentSponsorRead",
    "TournamentSponsorUpdate",
)

_Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
# The column is a 4-byte integer.
_SortOrder = Annotated[int, Field(ge=0, le=10_000)]


class TournamentSponsorRead(BaseRead):
    tournament_id: int
    name: str
    label: str | None
    url: str | None
    logo_url: str | None
    sort_order: int


# Neither write schema carries ``logo_url``: only the logo upload/delete subjects write it.
class TournamentSponsorCreate(BaseModel):
    tournament_id: int
    name: _Line
    label: _Line | None = None
    url: HttpUrl | None = None
    sort_order: _SortOrder = 0


class TournamentSponsorUpdate(BaseModel):
    name: _Line | None = None
    label: _Line | None = None
    url: HttpUrl | None = None
    sort_order: _SortOrder | None = None
