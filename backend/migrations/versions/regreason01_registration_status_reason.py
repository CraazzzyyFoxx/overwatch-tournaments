"""Why an organizer marked an entry incomplete or rejected it, in their own words for the player.

Revision ID: regreason01
Revises: cast04
Create Date: 2026-12-26 18:00:00.000000

One nullable column without a default: no table is rewritten.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "regreason01"
down_revision: str | Sequence[str] | None = "cast04"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Every tournament page reads the entries: whoever holds the table must not have them all queue behind this.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.add_column("registration_entry", sa.Column("status_reason", sa.Text(), nullable=True), schema="registration")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.drop_column("registration_entry", "status_reason", schema="registration")
