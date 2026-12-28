from datetime import date, datetime

from pydantic import BaseModel, Field

from src.schemas.prize import PrizePool

__all__ = (
    "TournamentArchiveSet",
    "TournamentCopySource",
    "TournamentCreate",
    "TournamentUpdate",
)

#: Upper bound on the published regulations. Not a storage limit (the column is
#: ``Text``) but a trust boundary: the document rides in the public tournament
#: read that every section of the page shell already fetches, so an unbounded
#: field would let one organizer inflate every request for their tournament.
#: ~32k characters is several pages of rules.
RULES_MAX_LENGTH = 32_000


class TournamentCreate(BaseModel):
    workspace_id: int
    #: The game the tournament is played in; always the caller's explicit choice (enabled in the workspace).
    discipline: str
    name: str
    # Public-URL slug. Slugified and uniqueness-checked server-side; left
    # blank, one is generated from `name` (see shared.services.tournament.slug).
    slug: str | None = None
    description: str | None = None
    is_hidden: bool = False
    start_date: date
    end_date: date
    auto_transitions_enabled: bool = True
    # Owner policy for canonical match ingest; false unless the authorized organizer sets it.
    logs_official: bool = False
    division_grid_version_id: int | None = None
    #: A past tournament of the same workspace and game to take the setup from, instead of the starter
    #: registration → formation pair. Of the fields above, one this request sends wins over the source's; without
    #: ``is_hidden`` the copy is created hidden.
    copy_from_id: int | None = None


class TournamentCopySource(BaseModel):
    """One tournament ``copy_from_id`` may name."""

    id: int
    name: str
    start_date: datetime | None


class TournamentUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    rules: str | None = Field(default=None, max_length=RULES_MAX_LENGTH)
    challonge_slug: str | None = None
    # Explicit rename of the public-URL slug (frozen otherwise). Slugified
    # server-side; the retired value keeps resolving via a slug_redirect row.
    slug: str | None = None
    is_finished: bool | None = None
    is_hidden: bool | None = None
    start_date: date | None = None
    end_date: date | None = None
    auto_transitions_enabled: bool | None = None
    discord_broadcasts_enabled: bool | None = None
    discord_dms_enabled: bool | None = None
    logs_official: bool | None = None
    # 900 is Twitch's maximum broadcast delay; the column carries the same CHECK.
    pov_stream_delay_s: int | None = Field(default=None, ge=0, le=900)
    division_grid_version_id: int | None = None
    # Replaced whole; ``null`` removes the pool.
    prize_pool: PrizePool | None = None


class TournamentArchiveSet(BaseModel):
    archived: bool
