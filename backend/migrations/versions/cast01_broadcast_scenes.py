"""Broadcast scenes for OBS: what a community has on air, its styles and their files.

Revision ID: cast01
Revises: remind02
Create Date: 2026-12-24 21:00:00.000000

Five tables in stream-service's ``stream`` schema. ``cast_state`` is one row per workspace: the tournament, the match
on air, the next one, the break timer and the caster's own map marks. ``cast_match`` logs which match was on air and
when. ``cast_style`` is a community's own look for the five scenes, ``cast_tournament_style`` the style chosen for one
tournament (no row: as in the previous tournament; NULL: the platform's template), ``cast_asset`` the uploaded
pictures, loops and fonts the styles are made of.

New tables only, so nothing that exists is locked. RBAC needs no backfill: the permission catalog and the system roles
are reconciled from code (``shared/rbac/bootstrap.py``).
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "cast01"
down_revision: str | Sequence[str] | None = "remind02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _common() -> tuple[sa.Column, ...]:
    return (
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
    )


def upgrade() -> None:
    op.create_table(
        "cast_state",
        *_common(),
        sa.Column("workspace_id", sa.BigInteger(), nullable=False),
        sa.Column("tournament_id", sa.BigInteger(), nullable=True),
        sa.Column("encounter_id", sa.BigInteger(), nullable=True),
        sa.Column("next_encounter_id", sa.BigInteger(), nullable=True),
        sa.Column("scene", sa.String(length=16), nullable=True),
        sa.Column("scene_command", sa.Integer(), server_default="0", nullable=False),
        sa.Column("scene_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("pause_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("swapped", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("marks", postgresql.JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("revision", sa.Integer(), server_default="0", nullable=False),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["tournament_id"], ["tournament.tournament.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["encounter_id"], ["encounter.encounter.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["next_encounter_id"], ["encounter.encounter.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("workspace_id"),
        schema="stream",
    )
    for column in ("tournament_id", "encounter_id", "next_encounter_id"):
        op.create_index(f"ix_stream_cast_state_{column}", "cast_state", [column], schema="stream")

    op.create_table(
        "cast_match",
        *_common(),
        sa.Column("workspace_id", sa.BigInteger(), nullable=False),
        sa.Column("tournament_id", sa.BigInteger(), nullable=False),
        sa.Column("encounter_id", sa.BigInteger(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["tournament_id"], ["tournament.tournament.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["encounter_id"], ["encounter.encounter.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        schema="stream",
    )
    op.create_index("ix_stream_cast_match_workspace_id", "cast_match", ["workspace_id"], schema="stream")
    op.create_index("ix_stream_cast_match_encounter_id", "cast_match", ["encounter_id"], schema="stream")
    op.create_index(
        "ix_stream_cast_match_tournament_started", "cast_match", ["tournament_id", "started_at"], schema="stream"
    )
    op.create_index(
        "uq_stream_cast_match_on_air",
        "cast_match",
        ["workspace_id"],
        unique=True,
        postgresql_where=sa.text("ended_at IS NULL"),
        schema="stream",
    )

    op.create_table(
        "cast_style",
        *_common(),
        sa.Column("workspace_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("document", postgresql.JSONB(), nullable=False),
        sa.Column("revision", sa.Integer(), server_default="1", nullable=False),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        schema="stream",
    )
    op.create_index("ix_stream_cast_style_workspace_id", "cast_style", ["workspace_id"], schema="stream")

    op.create_table(
        "cast_tournament_style",
        *_common(),
        sa.Column("tournament_id", sa.BigInteger(), nullable=False),
        sa.Column("style_id", sa.BigInteger(), nullable=True),
        sa.ForeignKeyConstraint(["tournament_id"], ["tournament.tournament.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["style_id"], ["stream.cast_style.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tournament_id"),
        schema="stream",
    )
    op.create_index("ix_stream_cast_tournament_style_style_id", "cast_tournament_style", ["style_id"], schema="stream")

    op.create_table(
        "cast_asset",
        *_common(),
        sa.Column("workspace_id", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("key", sa.String(length=300), nullable=False),
        sa.Column("content_type", sa.String(length=64), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.CheckConstraint("kind IN ('image', 'video', 'font')", name="ck_stream_cast_asset_kind"),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        schema="stream",
    )
    op.create_index("ix_stream_cast_asset_workspace_id", "cast_asset", ["workspace_id"], schema="stream")


def downgrade() -> None:
    for table in ("cast_asset", "cast_tournament_style", "cast_style", "cast_match", "cast_state"):
        op.drop_table(table, schema="stream")
