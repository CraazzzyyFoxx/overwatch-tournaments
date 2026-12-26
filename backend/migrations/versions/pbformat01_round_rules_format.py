"""Remember the stage format a round's pre-game rules were chosen for.

Revision ID: pbformat01
Revises: regreason01
Create Date: 2026-12-26 18:00:00.000000

A round number names another match once the stage changes its format, so the rules saved under it have to be looked over.
Rows of today are taken as chosen for the format their stage has.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "pbformat01"
down_revision: str | Sequence[str] | None = "regreason01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Every pre-game room reads the table: it must not queue behind this.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.add_column(
        "pick_ban_config",
        sa.Column(
            "stage_type", postgresql.ENUM(name="stagetype", schema="tournament", create_type=False), nullable=True
        ),
        schema="tournament",
    )
    op.execute(
        """
        UPDATE tournament.pick_ban_config AS config
        SET stage_type = stage.stage_type
        FROM tournament.stage AS stage
        WHERE stage.id = config.stage_id AND config.round IS NOT NULL
        """
    )


def downgrade() -> None:
    op.drop_column("pick_ban_config", "stage_type", schema="tournament")
