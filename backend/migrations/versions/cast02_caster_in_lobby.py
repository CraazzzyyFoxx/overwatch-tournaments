"""The caster and the teams: is he in their game lobby yet, until when they wait, and whom to invite.

Revision ID: cast02
Revises: cast01
Create Date: 2026-12-25 12:00:00.000000

Four nullable columns of ``stream.cast_state``, one row per community: nothing is rewritten.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "cast02"
down_revision: str | Sequence[str] | None = "cast01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ANSWERS = ("lobby", "next_lobby")


def upgrade() -> None:
    for column in ANSWERS:
        op.add_column("cast_state", sa.Column(column, sa.String(length=8), nullable=True), schema="stream")
        op.create_check_constraint(
            f"ck_stream_cast_state_{column}", "cast_state", f"{column} IN ('joined', 'released')", schema="stream"
        )
    op.add_column("cast_state", sa.Column("wait_until", sa.DateTime(timezone=True), nullable=True), schema="stream")
    op.add_column("cast_state", sa.Column("invite_tag", sa.String(length=64), nullable=True), schema="stream")


def downgrade() -> None:
    op.drop_column("cast_state", "invite_tag", schema="stream")
    op.drop_column("cast_state", "wait_until", schema="stream")
    for column in reversed(ANSWERS):
        op.drop_constraint(f"ck_stream_cast_state_{column}", "cast_state", schema="stream", type_="check")
        op.drop_column("cast_state", column, schema="stream")
