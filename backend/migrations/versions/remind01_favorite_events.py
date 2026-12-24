"""``players.favorite_event``: the events of starred players.

Revision ID: remind01
Revises: sessvis01
Create Date: 2026-12-24 20:00:00.000000

The queue and the memory of what starred players did. The table is new and empty; its two foreign keys lock
``players.user`` and ``tournament.tournament`` for an instant, and a table that is busy fails the migration at once
instead of queueing the site behind it. Run it again then.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "remind01"
down_revision: str | Sequence[str] | None = "sessvis01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: Under Postgres' ``deadlock_timeout`` (1 s): in a cycle with a live transaction this migration gives way, not the site.
LOCK_TIMEOUT = "900ms"


def upgrade() -> None:
    op.execute(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'")
    op.create_table(
        "favorite_event",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("kind", sa.String(length=64), nullable=False),
        sa.Column("tournament_id", sa.BigInteger(), nullable=False),
        sa.Column("player_id", sa.BigInteger(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("announced_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["tournament_id"], ["tournament.tournament.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["player_id"], ["players.user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tournament_id", "player_id", "kind", "day", name="uq_favorite_event"),
        schema="players",
    )
    op.create_index(
        "ix_favorite_event_pending",
        "favorite_event",
        ["kind", "tournament_id"],
        schema="players",
        postgresql_where=sa.text("announced_at IS NULL"),
    )
    op.create_index(op.f("ix_players_favorite_event_player_id"), "favorite_event", ["player_id"], schema="players")


def downgrade() -> None:
    op.execute(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'")
    op.drop_table("favorite_event", schema="players")
