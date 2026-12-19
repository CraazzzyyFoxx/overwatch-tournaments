"""Covering per-member indexes on ``stats.fact``; drop the two non-covering ones they replace.

Revision ID: factcover01
Revises: stagemerge01
Create Date: 2026-12-19 00:00:00.000000

A member's fact rows sit on thousands of heap pages: the heap is in ingest order (match by match), and only a third
of it is whole-match rows (``segment = 0``). The per-member partial indexes found the rows but not their values, so
a player-profile read fetched each row from the heap. On production, one ``users.characters`` read on a cold cache
was 6 575 random page reads, 18 s of the 18.7 s it took; warm, the same read took 0.4 s. With the values in the
index the reads are index-only. Measured on production: 4.7-27 s -> 0.26-0.42 s for ``users.characters``, the hero
leaderboard's fact scan 24 s -> 1.7 s.

Created (all partial on whole-match rows):

* ``ix_fact_member_stat_cover (workspace_member_id, stat_id) INCLUDE (match_id, encounter_team_id, value)
  WHERE segment = 0 AND entity_id IS NULL`` -- player totals per member and stat (compare, overview, records).
  Replaces ``ix_fact_member_stat_total``: the same key and predicate.
* ``ix_fact_member_entity_cover (workspace_member_id, entity_id, stat_id) INCLUDE (match_id, encounter_team_id,
  value) WHERE segment = 0 AND entity_id IS NOT NULL`` -- hero rows per member, hero and stat (hero leaderboard,
  compare, profile heroes). Replaces ``ix_fact_member_entity_total``: the same key and predicate.
* ``ix_fact_member_match_entity (workspace_member_id, match_id, entity_id, stat_id) INCLUDE (value,
  encounter_team_id) WHERE segment = 0 AND entity_id IS NOT NULL`` -- one member's hero rows of one match, the
  ``(match, member, hero)`` probes of the profile hero reads (``_build_eligible_hero_stats_cte``).

``stats.fact`` takes every ingest, so the indexes are built and the old ones dropped ``CONCURRENTLY`` (reads and
writes go on) inside ``autocommit_block``, as in ``tidx01``. The old ones go only after the new ones are valid. An
interrupted build leaves an INVALID index that ``IF NOT EXISTS`` would keep; it is dropped first, so re-running the
upgrade repairs it. Every statement is idempotent. Index-only scans need the visibility map: production's
``stats.fact`` was vacuumed by hand when these indexes were first built there.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "factcover01"
down_revision: str | Sequence[str] | None = "stagemerge01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_IS_INVALID = "SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)"
_TOTAL = "WHERE segment = 0 AND entity_id IS NULL"
_HERO = "WHERE segment = 0 AND entity_id IS NOT NULL"

_CREATED = {
    "ix_fact_member_stat_cover": f"(workspace_member_id, stat_id) INCLUDE (match_id, encounter_team_id, value) {_TOTAL}",
    "ix_fact_member_entity_cover": (
        f"(workspace_member_id, entity_id, stat_id) INCLUDE (match_id, encounter_team_id, value) {_HERO}"
    ),
    "ix_fact_member_match_entity": (
        f"(workspace_member_id, match_id, entity_id, stat_id) INCLUDE (value, encounter_team_id) {_HERO}"
    ),
}
_REPLACED = {
    "ix_fact_member_stat_total": f"(workspace_member_id, stat_id) {_TOTAL}",
    "ix_fact_member_entity_total": f"(workspace_member_id, entity_id, stat_id) {_HERO}",
}


def _create(name: str, definition: str) -> None:
    if op.get_bind().execute(sa.text(_IS_INVALID), {"name": f"stats.{name}"}).scalar():
        op.execute(f"DROP INDEX CONCURRENTLY stats.{name}")
    op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON stats.fact {definition}")


def upgrade() -> None:
    with op.get_context().autocommit_block():
        for name, definition in _CREATED.items():
            _create(name, definition)
        for name in _REPLACED:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS stats.{name}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for name, definition in _REPLACED.items():
            _create(name, definition)
        for name in _CREATED:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS stats.{name}")
