"""A mix can have a start time, with one reminder half an hour before it.

Revision ID: mixstart01
Revises: mixpts01

Both columns are empty for every existing mix: nothing was scheduled. No index: the reminders tick reads the few open
mixes that have a time.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "mixstart01"
down_revision: str | Sequence[str] | None = "mixpts01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("custom_game", sa.Column("starts_at", sa.DateTime(timezone=True), nullable=True), schema="mix")
    op.add_column("custom_game", sa.Column("remind_at", sa.DateTime(timezone=True), nullable=True), schema="mix")


def downgrade() -> None:
    op.drop_column("custom_game", "remind_at", schema="mix")
    op.drop_column("custom_game", "starts_at", schema="mix")
