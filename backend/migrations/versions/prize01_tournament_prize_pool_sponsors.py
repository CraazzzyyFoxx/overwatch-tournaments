"""Add ``tournament.tournament.prize_pool`` and ``tournament.tournament_sponsor``.

Revision ID: prize01
Revises: notifgame01
Create Date: 2026-12-22 00:00:00.000000

Organizers announced the prize pool in the last line of the description. The pool
is one JSONB document (currency, total, prizes by place) because it is always read
and written whole; its shape is owned by ``src.schemas.prize.PrizePool``. NULL means
no pool.

Sponsors are rows, not part of that document: each one's logo is uploaded by a
request of its own that needs an id to write to.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "prize01"
down_revision: str | Sequence[str] | None = "notifgame01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "tournament",
        sa.Column("prize_pool", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        schema="tournament",
    )
    op.create_table(
        "tournament_sponsor",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("tournament_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("label", sa.String(length=100), nullable=True),
        sa.Column("url", sa.Text(), nullable=True),
        sa.Column("logo_url", sa.String(), nullable=True),
        sa.Column("sort_order", sa.Integer(), server_default="0", nullable=False),
        sa.ForeignKeyConstraint(["tournament_id"], ["tournament.tournament.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        schema="tournament",
    )
    op.create_index(
        op.f("ix_tournament_tournament_sponsor_tournament_id"),
        "tournament_sponsor",
        ["tournament_id"],
        unique=False,
        schema="tournament",
    )


def downgrade() -> None:
    op.drop_table("tournament_sponsor", schema="tournament")
    op.drop_column("tournament", "prize_pool", schema="tournament")
