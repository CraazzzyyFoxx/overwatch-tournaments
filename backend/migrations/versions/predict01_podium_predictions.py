"""Add ``tournament.prediction`` and post ``predictions.opened`` where registration openings are posted.

Revision ID: predict01
Revises: swissprog01

A community that already posts ``registration.opened`` to Discord gets the new kind too; one that switched the
registration posts off keeps its channel quiet.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "predict01"
down_revision: str | Sequence[str] | None = "swissprog01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The foreign keys lock the tournament, team and account tables: fail fast rather than queue every write behind.
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.create_table(
        "prediction",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("tournament_id", sa.BigInteger(), nullable=False),
        sa.Column("auth_user_id", sa.BigInteger(), nullable=False),
        sa.Column("place", sa.SmallInteger(), nullable=False),
        sa.Column("team_id", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("place BETWEEN 1 AND 3", name="ck_prediction_place"),
        sa.ForeignKeyConstraint(["tournament_id"], ["tournament.tournament.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["auth_user_id"], ["auth.user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["team_id"], ["tournament.team.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tournament_id", "auth_user_id", "place", name="uq_prediction_user_place"),
        sa.UniqueConstraint("tournament_id", "auth_user_id", "team_id", name="uq_prediction_user_team"),
        schema="tournament",
    )
    op.create_index("ix_prediction_auth_user_id", "prediction", ["auth_user_id"], schema="tournament")
    op.create_index("ix_prediction_team_id", "prediction", ["team_id"], schema="tournament")

    op.alter_column(
        "notification_workspace_config",
        "broadcast_kinds",
        server_default=sa.text("""'["registration.opened", "check_in.opened", "predictions.opened"]'"""),
    )
    op.execute(
        """
        UPDATE notification_workspace_config
        SET broadcast_kinds = broadcast_kinds || '["predictions.opened"]'::jsonb
        WHERE broadcast_kinds @> '["registration.opened"]'::jsonb
          AND NOT broadcast_kinds @> '["predictions.opened"]'::jsonb
        """
    )


def downgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.execute("UPDATE notification_workspace_config SET broadcast_kinds = broadcast_kinds - 'predictions.opened'")
    op.alter_column(
        "notification_workspace_config",
        "broadcast_kinds",
        server_default=sa.text("""'["registration.opened", "check_in.opened"]'"""),
    )
    op.drop_table("prediction", schema="tournament")
