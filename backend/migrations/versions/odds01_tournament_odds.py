"""Store the title and place odds of a live tournament, and the strengths they start from.

Revision ID: odds01
Revises: underrate01
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "odds01"
down_revision: str | Sequence[str] | None = "underrate01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.create_table(
        "tournament_odds",
        sa.Column("tournament_id", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("generation", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("teams", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.Column("start", JSONB(), nullable=True),
        sa.Column("computed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("status IN ('ready', 'waiting', 'unsupported', 'failed')", name="ck_tournament_odds_status"),
        sa.ForeignKeyConstraint(["tournament_id"], ["tournament.tournament.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("tournament_id"),
        schema="analytics",
    )
    for name in ("strength", "strength_sd"):
        op.add_column("standings_distribution", sa.Column(name, sa.Float(), nullable=True), schema="analytics")


def downgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    for name in ("strength_sd", "strength"):
        op.drop_column("standings_distribution", name, schema="analytics")
    op.drop_table("tournament_odds", schema="analytics")
