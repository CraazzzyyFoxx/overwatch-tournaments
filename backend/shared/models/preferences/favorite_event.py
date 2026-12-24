from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Index, String, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column

from shared.core import db
from shared.models.identity.user import User
from shared.models.tournament.tournament import Tournament

__all__ = ("FavoriteEvent",)


class FavoriteEvent(db.TimeStampIntegerMixin):
    """Something a starred player did in a tournament, and whether their fans were told.

    About the player, never about a fan: the reminders tick (tournament-service) writes one row per event and sends it
    to whoever stars the player when it is announced. The unique key is what makes an event happen once, on any number
    of replicas and after a re-approval, so rows are kept after they are announced.
    """

    __tablename__ = "favorite_event"
    __table_args__ = (
        UniqueConstraint("tournament_id", "player_id", "kind", "day", name="uq_favorite_event"),
        # The tick's queue: the few rows still to announce, out of all that ever were.
        Index("ix_favorite_event_pending", "kind", "tournament_id", postgresql_where=text("announced_at IS NULL")),
        {"schema": "players"},
    )

    #: The notification kind it is announced as (``favorite.playing``).
    kind: Mapped[str] = mapped_column(String(64))
    tournament_id: Mapped[int] = mapped_column(ForeignKey(Tournament.id, ondelete="CASCADE"))
    player_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), index=True)
    #: The community-local day of an event that may repeat on another day; one constant for the once-per-tournament ones.
    day: Mapped[date] = mapped_column(Date())
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    announced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
