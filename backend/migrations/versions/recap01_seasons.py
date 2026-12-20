"""Overwatch annual snapshots, the per-account ``recap.ready`` notice ledger and opt-in cards."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "recap01"
down_revision = "mvfast01"
branch_labels = None
depends_on = None


def _year():
    return sa.Column("year", sa.Integer, sa.ForeignKey("stats.recap_season.year", ondelete="CASCADE"), primary_key=True)


def _owner():
    return sa.Column("owner_id", sa.BigInteger, sa.ForeignKey("auth.user.id", ondelete="CASCADE"), primary_key=True)


def upgrade() -> None:
    op.create_table(
        "recap_season",
        sa.Column("year", sa.Integer, primary_key=True, autoincrement=False),
        sa.Column("built_on", sa.Date, nullable=False),
        sa.Column("scopes", JSONB, nullable=False),
        sa.Column("announced", sa.Boolean, nullable=False, server_default="false"),
        schema="stats",
    )
    op.create_table(
        "recap_profile",
        _year(),
        sa.Column("player_id", sa.BigInteger, primary_key=True),
        sa.Column("stories", JSONB, nullable=False),
        schema="stats",
    )
    op.create_table("recap_invitation", _owner(), _year(), schema="stats")
    op.create_table(
        "recap_share",
        _owner(),
        _year(),
        sa.Column("scope", sa.String(20), primary_key=True),
        sa.Column("kind", sa.String(8), primary_key=True),
        sa.Column("player_id", sa.BigInteger, sa.ForeignKey("players.user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token", sa.String(32), nullable=False, unique=True),
        sa.Column("card", JSONB, nullable=False),
        sa.CheckConstraint("kind IN ('personal', 'awards', 'duo')", name="ck_recap_share_kind"),
        schema="stats",
    )


def downgrade() -> None:
    for table in ("recap_share", "recap_invitation", "recap_profile", "recap_season"):
        op.drop_table(table, schema="stats")
