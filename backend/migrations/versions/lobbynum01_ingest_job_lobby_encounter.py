"""``stats.ingest_job.lobby_encounter_id``: the match number our lobby code wrote into the log.

Revision ID: lobbynum01
Revises: factdrop01

One nullable column, nothing is rewritten. No foreign key: the number is a claim and may name nothing.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "lobbynum01"
down_revision: str | Sequence[str] | None = "factdrop01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.add_column("ingest_job", sa.Column("lobby_encounter_id", sa.Integer(), nullable=True), schema="stats")


def downgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.drop_column("ingest_job", "lobby_encounter_id", schema="stats")
