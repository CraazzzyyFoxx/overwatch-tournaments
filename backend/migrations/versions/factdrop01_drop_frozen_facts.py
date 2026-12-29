"""Drop ``stats.fact``, the frozen copy ``statline01`` kept as its way back.

Revision ID: factdrop01
Revises: playerread01

Nothing reads or writes it since 2026-12-23. From here on ``statline01`` cannot be taken back.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "factdrop01"
down_revision: str | Sequence[str] | None = "playerread01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Its foreign keys lock the match tables too, for the moment of the drop.
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.execute("DROP TABLE stats.fact")
    op.execute("DROP FUNCTION stats.fact_frozen()")


def downgrade() -> None:
    raise NotImplementedError("factdrop01 drops the frozen rows; restore stats.fact from a backup made before it.")
