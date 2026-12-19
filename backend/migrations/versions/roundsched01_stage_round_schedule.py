"""``tournament.stage_round_schedule``: a stage round's planned start, applied to its matches when they are generated.

Revision ID: roundsched01
Revises: stagemerge01
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "roundsched01"
down_revision: str | Sequence[str] | None = "stagemerge01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "stage_round_schedule",
        sa.Column("stage_id", sa.Integer(), sa.ForeignKey("tournament.stage.id", ondelete="CASCADE"), nullable=False),
        sa.Column("round", sa.Integer(), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("stage_id", "round"),
        schema="tournament",
    )


def downgrade() -> None:
    op.drop_table("stage_round_schedule", schema="tournament")
