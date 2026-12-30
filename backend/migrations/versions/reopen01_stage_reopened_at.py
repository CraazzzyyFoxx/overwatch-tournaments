"""``tournament.flow_node.reopened_at``: a stage a person took back stays open until one of its matches changes.

Revision ID: reopen01
Revises: odds01

One nullable column, nothing is rewritten.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "reopen01"
down_revision: str | Sequence[str] | None = "odds01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.add_column("flow_node", sa.Column("reopened_at", sa.DateTime(timezone=True), nullable=True), schema="tournament")


def downgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.drop_column("flow_node", "reopened_at", schema="tournament")
