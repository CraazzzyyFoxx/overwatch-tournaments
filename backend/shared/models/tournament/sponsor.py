from sqlalchemy import ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from shared.core import db

__all__ = ("TournamentSponsor",)


class TournamentSponsor(db.TimeStampIntegerMixin):
    """One sponsor of a tournament, shown on the strip under its hero.

    Belongs to the tournament, not to the workspace: a past tournament keeps the
    sponsors and the logos it was played with.
    """

    __tablename__ = "tournament_sponsor"
    __table_args__ = ({"schema": "tournament"},)

    tournament_id: Mapped[int] = mapped_column(
        ForeignKey("tournament.tournament.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    #: What the sponsor is to the tournament ("General partner"), in the organizer's words.
    label: Mapped[str | None] = mapped_column(String(100), nullable=True)
    url: Mapped[str | None] = mapped_column(Text(), nullable=True)
    #: S3 public URL under ``avatars/tournament_sponsors/{id}/``, written only by the logo upload/delete
    #: subjects. NULL renders the name instead.
    logo_url: Mapped[str | None] = mapped_column(String(), nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer(), nullable=False, server_default="0", default=0)
