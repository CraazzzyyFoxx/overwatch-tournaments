"""``tournament.stage_round_schedule``: a stage round's planned start, applied to its matches when they are generated.

Backfilled from the rounds scheduled before plans existed: a round's plan is the time most of its matches carry
(ties to the earliest), the same time the admin round schedule showed for it.

Revision ID: roundsched01
Revises: factcover01
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "roundsched01"
down_revision: str | Sequence[str] | None = "factcover01"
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
    op.execute(
        """
        INSERT INTO tournament.stage_round_schedule (stage_id, round, starts_at)
        SELECT DISTINCT ON (stage_id, round) stage_id, round, scheduled_at
        FROM (
            SELECT be.stage_id, be.round, e.scheduled_at, count(*) AS matches
            FROM tournament.bracket_encounter be
            JOIN encounter.encounter e ON e.id = be.encounter_id
            WHERE e.scheduled_at IS NOT NULL AND be.stage_id IS NOT NULL
            GROUP BY be.stage_id, be.round, e.scheduled_at
        ) times
        ORDER BY stage_id, round, matches DESC, scheduled_at
        """
    )


def downgrade() -> None:
    op.drop_table("stage_round_schedule", schema="tournament")
