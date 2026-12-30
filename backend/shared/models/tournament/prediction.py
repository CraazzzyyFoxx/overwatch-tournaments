from sqlalchemy import CheckConstraint, ForeignKey, Index, SmallInteger, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from shared.core import db
from shared.models.identity.auth_user import AuthUser
from shared.models.tournament.team import Team
from shared.models.tournament.tournament import Tournament

__all__ = ("Prediction",)


class Prediction(db.TimeStampIntegerMixin):
    """One place of an account's podium prediction for a tournament; the prediction is all rows of its ``round``: 1 is
    made before the first match, 2 between the group and the playoff.

    Points are never stored: they are counted on read from ``tournament.participant_result``.
    """

    __tablename__ = "prediction"
    __table_args__ = (
        UniqueConstraint("tournament_id", "auth_user_id", "round", "place", name="uq_prediction_user_place"),
        UniqueConstraint("tournament_id", "auth_user_id", "round", "team_id", name="uq_prediction_user_team"),
        CheckConstraint("place BETWEEN 1 AND 3", name="ck_prediction_place"),
        Index("ix_prediction_auth_user_id", "auth_user_id"),
        Index("ix_prediction_team_id", "team_id"),
        {"schema": "tournament"},
    )

    tournament_id: Mapped[int] = mapped_column(ForeignKey(Tournament.id, ondelete="CASCADE"))
    auth_user_id: Mapped[int] = mapped_column(ForeignKey(AuthUser.id, ondelete="CASCADE"))
    round: Mapped[int] = mapped_column(SmallInteger(), default=1, server_default="1")
    place: Mapped[int] = mapped_column(SmallInteger())
    team_id: Mapped[int] = mapped_column(ForeignKey(Team.id, ondelete="CASCADE"))
