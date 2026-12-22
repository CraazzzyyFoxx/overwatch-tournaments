from datetime import date
from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from shared.core.db import Base

__all__ = ("RecapSeason", "RecapProfile", "RecapInvitation", "RecapShare")


class RecapSeason(Base):
    __tablename__ = "recap_season"
    __table_args__ = {"schema": "stats"}

    year: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    built_on: Mapped[date] = mapped_column()
    scopes: Mapped[dict[str, Any]] = mapped_column(JSONB)
    announced: Mapped[bool] = mapped_column(server_default="false")


class RecapProfile(Base):
    """One year's stories for one player; never fetch the entire population for a request."""

    __tablename__ = "recap_profile"
    __table_args__ = {"schema": "stats"}

    year: Mapped[int] = mapped_column(ForeignKey("stats.recap_season.year", ondelete="CASCADE"), primary_key=True)
    player_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    stories: Mapped[dict[str, Any]] = mapped_column(JSONB)


class RecapInvitation(Base):
    """Ledger of the one in-site ``recap.ready`` notification per account and season (claimed by the stats worker)."""

    __tablename__ = "recap_invitation"
    __table_args__ = {"schema": "stats"}

    owner_id: Mapped[int] = mapped_column(ForeignKey("auth.user.id", ondelete="CASCADE"), primary_key=True)
    year: Mapped[int] = mapped_column(ForeignKey("stats.recap_season.year", ondelete="CASCADE"), primary_key=True)


class RecapShare(Base):
    """Consent covers the card as published, not the next daily recalculation."""

    __tablename__ = "recap_share"
    __table_args__ = (
        CheckConstraint("kind IN ('personal', 'awards', 'duo')", name="ck_recap_share_kind"),
        {"schema": "stats"},
    )

    owner_id: Mapped[int] = mapped_column(ForeignKey("auth.user.id", ondelete="CASCADE"), primary_key=True)
    year: Mapped[int] = mapped_column(ForeignKey("stats.recap_season.year", ondelete="CASCADE"), primary_key=True)
    scope: Mapped[str] = mapped_column(String(20), primary_key=True)
    kind: Mapped[str] = mapped_column(String(8), primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.user.id", ondelete="CASCADE"))
    token: Mapped[str] = mapped_column(String(32), unique=True)
    card: Mapped[dict[str, Any]] = mapped_column(JSONB)
