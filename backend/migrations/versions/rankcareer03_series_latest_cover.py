"""Cover the "newest row of every career series" read; replace the series index it extends.

Revision ID: rankcareer03
Revises: recap01
Create Date: 2026-12-20 00:00:00.000000

The collector asks ``rank.career_snapshot`` for the newest ``(season, digest)`` of every series of one account on
every poll (``collector.career._latest_series``: ``DISTINCT ON (platform, queue, character) ... ORDER BY captured_at
DESC, id DESC``), and the portrait for the newest row of every series of a few accounts (``portrait._latest_rows``).
``ix_career_snapshot_series_captured`` stops at ``captured_at``: each read re-sorted by ``id`` and fetched every
version of every series from the heap for ``discipline``, ``season`` and ``digest`` (~18 random heap pages a poll on
production, 213k polls in 17 days). Ending the key with ``id DESC`` removes the sort; ``INCLUDE (discipline, season,
digest)`` makes the poll an index-only scan. The old index is a prefix of the new one, so it goes.

Built CONCURRENTLY: the collector writes the table while the index builds. An INVALID leftover of a failed build is
dropped first, so a re-run after a crash completes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "rankcareer03"
down_revision: str | Sequence[str] | None = "recap01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_IS_INVALID = "SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)"
_SERIES = 'social_account_id, platform, queue, "character"'
_CREATED = (
    "ix_career_snapshot_series_latest",
    f"({_SERIES}, captured_at DESC, id DESC) INCLUDE (discipline, season, digest)",
)
_REPLACED = ("ix_career_snapshot_series_captured", f"({_SERIES}, captured_at DESC)")


def _create(name: str, definition: str) -> None:
    if op.get_bind().execute(sa.text(_IS_INVALID), {"name": f"rank.{name}"}).scalar():
        op.execute(f"DROP INDEX CONCURRENTLY rank.{name}")
    op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON rank.career_snapshot {definition}")


def upgrade() -> None:
    with op.get_context().autocommit_block():
        _create(*_CREATED)
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS rank.{_REPLACED[0]}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        _create(*_REPLACED)
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS rank.{_CREATED[0]}")
