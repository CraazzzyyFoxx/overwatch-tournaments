"""Post ``tournament.finished`` where registration openings are posted.

Revision ID: finish01
Revises: cast01

A community that already posts ``registration.opened`` to Discord gets the new kind too; one that switched the
registration posts off keeps its channel quiet.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "finish01"
down_revision: str | Sequence[str] | None = "cast01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.alter_column(
        "notification_workspace_config",
        "broadcast_kinds",
        server_default=sa.text(
            """'["registration.opened", "check_in.opened", "predictions.opened", "tournament.finished"]'"""
        ),
    )
    op.execute(
        """
        UPDATE notification_workspace_config
        SET broadcast_kinds = broadcast_kinds || '["tournament.finished"]'::jsonb
        WHERE broadcast_kinds @> '["registration.opened"]'::jsonb
          AND NOT broadcast_kinds @> '["tournament.finished"]'::jsonb
        """
    )


def downgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.execute("UPDATE notification_workspace_config SET broadcast_kinds = broadcast_kinds - 'tournament.finished'")
    op.alter_column(
        "notification_workspace_config",
        "broadcast_kinds",
        server_default=sa.text("""'["registration.opened", "check_in.opened", "predictions.opened"]'"""),
    )
