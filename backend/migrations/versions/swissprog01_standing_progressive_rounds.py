"""Store cumulative points by closed round for opt-in team Swiss standings.

Revision ID: swissprog01
Revises: mvfast01

Existing standings keep NULL. Only recalculating a stage that opts in writes a history.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "swissprog01"
down_revision: str | Sequence[str] | None = "mvfast01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("standing", sa.Column("progressive_rounds", sa.JSON(), nullable=True), schema="tournament")


def downgrade() -> None:
    op.drop_column("standing", "progressive_rounds", schema="tournament")
