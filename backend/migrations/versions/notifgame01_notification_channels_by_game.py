"""A game's own channel for tournament announcements: ``notification_workspace_config.discord_channels``.

Revision ID: notifgame01
Revises: marvelrivals01
Create Date: 2026-12-22 00:00:00.000000

``{discipline code: channel id}``; a game without an entry keeps posting to ``discord_channel_id``. A constant default
adds the column without rewriting the table, and code from before this revision inserts rows without naming it.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "notifgame01"
down_revision: str | Sequence[str] | None = "marvelrivals01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "notification_workspace_config",
        sa.Column("discord_channels", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'")),
    )


def downgrade() -> None:
    op.drop_column("notification_workspace_config", "discord_channels")
