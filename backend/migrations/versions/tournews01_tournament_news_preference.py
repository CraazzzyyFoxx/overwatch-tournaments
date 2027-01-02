"""Add ``notification_preference.tournament_news``: tell me of every registration that opens.

Revision ID: tournews01
Revises: mixstart01

Off for every account. A constant default is stored in the catalogue, so the table is not rewritten; the lock is held
for that one catalogue write.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "tournews01"
down_revision: str | Sequence[str] | None = "mixstart01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Fail fast rather than queue every read of the switches behind a long transaction.
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.add_column(
        "notification_preference",
        sa.Column("tournament_news", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("notification_preference", "tournament_news")
