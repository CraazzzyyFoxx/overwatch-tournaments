from datetime import datetime

from pydantic import BaseModel

from shared.schemas.challonge import ChallongeMatch, ChallongeParticipant, ChallongeTournament

__all__ = ("ChallongeBudgetRead", "ChallongeTournament", "ChallongeMatch", "ChallongeParticipant")


class ChallongeBudgetRead(BaseModel):
    """The Challonge plan's request quota as counted here, and what one import of the tournament costs."""

    limit: int
    window_days: int
    #: Calls counted in the window; calls made before the counter existed are not in it.
    used: int
    #: 0 while Challonge refuses (``spent_until``), else ``limit - used``.
    remaining: int
    #: When Challonge said the quota refills, while it is spent.
    spent_until: datetime | None
    #: Requests one import of this tournament makes: participants and matches per Challonge source.
    import_cost: int
