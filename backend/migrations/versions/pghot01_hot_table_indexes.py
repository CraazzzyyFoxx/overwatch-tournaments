"""Index ``encounter.team`` by encounter, drop the claim indexes of ``rank.account_state``, rebuild ``rank.fetch_log``'s.

Revision ID: pghot01
Revises: predict01
Create Date: 2026-12-23 00:00:00.000000

``selectinload(Encounter.teams)`` reads ``encounter.team`` by ``encounter_id`` without ``active``, and both indexes that
start with ``encounter_id`` are partial (``WHERE active``), so PostgreSQL walked a foreign index whole: 67 pages for two
rows, 436k calls and 227 s in 47 hours on production. ``ix_team_encounter_slot`` answers it in 3 pages.

``ix_account_state_due`` and ``ix_account_state_priority`` hold ``next_eligible_at`` and ``last_checked_at``, which every
poll changes, so none of the table's 878k updates in 20 days could be HOT. The table is 3 000 rows in 80 pages: the scan
that replaces them costs less than keeping them.

``rank.fetch_log`` keeps 88 MB of indexes on 126k rows, bloat of a longer retention; ``REINDEX`` returns it.

Everything runs CONCURRENTLY: the previous release reads and writes these tables meanwhile. An INVALID leftover of a
failed build is dropped first, so a re-run after a crash completes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "pghot01"
down_revision: str | Sequence[str] | None = "predict01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_IS_INVALID = "SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)"
# An interrupted REINDEX leaves invalid ``*_ccnew``/``*_ccold`` copies on the table and its TOAST table, which a second
# REINDEX skips and every write maintains. The copies of a running one are locked by it for as long as it runs.
_REINDEX_LEFTOVERS = """
    SELECT i.indexrelid::regclass::text
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = 'rank.fetch_log'::regclass
    WHERE i.indrelid IN (t.oid, t.reltoastrelid)
      AND NOT i.indisvalid
      AND c.relname ~ '_cc(new|old)[0-9]*$'
      AND NOT EXISTS (
          SELECT 1 FROM pg_locks l
          WHERE l.locktype = 'relation'
            AND l.relation = i.indexrelid
            AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND l.mode = 'ShareUpdateExclusiveLock'
      )
"""
_CREATED = ("encounter.team", "ix_team_encounter_slot", "(encounter_id, slot)")
_DROPPED = (
    ("rank.account_state", "ix_account_state_due", "(discipline, status, next_eligible_at, last_checked_at)"),
    ("rank.account_state", "ix_account_state_priority", "(priority_tier, last_checked_at)"),
)


def _create(table: str, name: str, definition: str) -> None:
    qualified = f"{table.partition('.')[0]}.{name}"
    if op.get_bind().execute(sa.text(_IS_INVALID), {"name": qualified}).scalar():
        op.execute(f"DROP INDEX CONCURRENTLY {qualified}")
    op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {table} {definition}")


def upgrade() -> None:
    with op.get_context().autocommit_block():
        _create(*_CREATED)
        for _, name, _ in _DROPPED:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS rank.{name}")
        for leftover in op.get_bind().execute(sa.text(_REINDEX_LEFTOVERS)).scalars().all():
            op.execute(f"DROP INDEX CONCURRENTLY {leftover}")
        op.execute("REINDEX TABLE CONCURRENTLY rank.fetch_log")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for index in _DROPPED:
            _create(*index)
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS encounter.ix_team_encounter_slot")
