"""The broadcast follows the game: the plate, the logs of the map in play, moments and the official recording.

Revision ID: cast03
Revises: cast02
Create Date: 2026-12-25 15:00:00.000000

``stream.cast_state`` has one row per community and ``stream.cast_match`` one per match on air; their new columns are
nullable or have a constant default. ``stream.session.user_id`` only loses NOT NULL: no table is rewritten.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "cast03"
down_revision: str | Sequence[str] | None = "cast02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

EMPTY = sa.text("'{}'::jsonb")


def upgrade() -> None:
    for column in (
        sa.Column("caster_hosts", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("banner", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("live_logs", postgresql.JSONB(astext_type=sa.Text()), server_default=EMPTY, nullable=False),
        sa.Column("replay_command", sa.Integer(), server_default="0", nullable=False),
    ):
        op.add_column("cast_state", column, schema="stream")
    op.add_column(
        "cast_match", sa.Column("broadcast_started_at", sa.DateTime(timezone=True), nullable=True), schema="stream"
    )
    op.alter_column("session", "user_id", existing_type=sa.BigInteger(), nullable=True, schema="stream")
    op.create_table(
        "cast_moment",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("workspace_id", sa.BigInteger(), nullable=False),
        sa.Column("encounter_id", sa.BigInteger(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("player", sa.String(length=64), nullable=True),
        sa.Column("kills", sa.Integer(), nullable=True),
        sa.Column("streak", sa.String(length=200), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("kind IN ('caster', 'kills')", name="ck_stream_cast_moment_kind"),
        sa.ForeignKeyConstraint(["encounter_id"], ["encounter.encounter.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("encounter_id", "streak", name="uq_stream_cast_moment_streak"),
        schema="stream",
    )
    op.create_index("ix_stream_cast_moment_workspace_id", "cast_moment", ["workspace_id"], schema="stream")
    op.create_index("ix_stream_cast_moment_encounter_at", "cast_moment", ["encounter_id", "at"], schema="stream")


#: What the older style document does not know is dropped; its colour ``focus`` becomes ``event``, which it is on every
#: scene that stays. ``text``, ``name`` and ``id`` are the organizer's own words, not colours.
OLDER_DOCUMENTS = r"""
UPDATE stream.cast_style
SET document = regexp_replace(
    jsonb_set(
        document - 'motion',
        '{scenes}',
        (
            SELECT jsonb_object_agg(
                scene.key,
                jsonb_set(
                    scene.value,
                    '{layers}',
                    (
                        SELECT coalesce(jsonb_agg(layer.value ORDER BY layer.ordinality), '[]')
                        FROM jsonb_array_elements(scene.value -> 'layers') WITH ORDINALITY AS layer
                        WHERE layer.value ->> 'type' NOT IN ('banner', 'result', 'mvp', 'picks')
                          AND coalesce(layer.value ->> 'source', '')
                              NOT IN ('result_map', 'pick_hero_1', 'pick_hero_2', 'pick_role')
                    )
                )
            )
            FROM jsonb_each(document -> 'scenes') AS scene
            WHERE scene.key NOT IN ('result', 'draft')
        )
    )::text,
    '"(?!text"|name"|id")([a-z_]+)": "focus(["-])',
    '"\1": "event\2',
    'g'
)::jsonb
"""


def downgrade() -> None:
    op.execute("UPDATE stream.cast_state SET scene = NULL, scene_at = NULL WHERE scene IN ('result', 'draft')")
    op.execute(OLDER_DOCUMENTS)
    op.drop_table("cast_moment", schema="stream")
    # Nobody's recording: the older code cannot read a session without a streamer.
    op.execute("DELETE FROM stream.session WHERE user_id IS NULL")
    op.alter_column("session", "user_id", existing_type=sa.BigInteger(), nullable=False, schema="stream")
    op.drop_column("cast_match", "broadcast_started_at", schema="stream")
    for column in ("replay_command", "live_logs", "banner", "caster_hosts"):
        op.drop_column("cast_state", column, schema="stream")
