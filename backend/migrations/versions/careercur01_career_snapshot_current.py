"""Keep one ``rank.career_snapshot`` row per career series and season: the newest.

Revision ID: careercur01
Revises: statline01
Create Date: 2026-12-23 00:00:00.000000

The collector appended a row on every poll that saw a career series move, and every reader takes the newest row of a
series: 146k rows on production, 82k of them newest, about 1 GB of growth a year, and finding the newest row cost
318 s per 47 hours (4.6 % of database time). The collector now updates the series' row of the season
(``CareerSnapshotRepository.save``); this migration brings the stored rows to that shape. The newest row
(``captured_at``, then ``id``) of each (account, platform, queue, character, season) stays, so the season totals and the
newest row of every series are what they were. The history inside a season is dropped for good.

Rebuild, not DELETE, like ``rankdedup01``: the survivors are copied aside, the table is truncated and they go back in
key order, so the rows of one account share pages and the heap returns to the filesystem. Nothing references the table.
It is locked ACCESS EXCLUSIVE for the rewrite (seconds), so a poll cannot land between the copy and the truncate.

The unique key replaces ``ix_career_snapshot_series_latest`` and covers no column an update changes, so an update can be
HOT. Until its containers are replaced (1-3 minutes) the previous release still INSERTs: a second row for a stored
season is a unique violation. The worker logs it and loses only that poll's profile and career write, its ranks being
committed before; the next poll writes them.
"""

import time
from collections.abc import Callable, Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.exc import OperationalError

revision: str = "careercur01"
down_revision: str | Sequence[str] | None = "statline01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

LOCK_NOT_AVAILABLE = "55P03"
LOCK_TIMEOUT = "3s"
LOCK_ATTEMPTS = 40
LOCK_BACKOFF_SECONDS = 6.0

_SERIES = 'social_account_id, platform, queue, "character"'

# ``DISTINCT ON`` compares NULLs as equal, as the key below does: ``season`` is NULL outside competitive.
KEEP_NEWEST = f"""
CREATE TEMPORARY TABLE career_snapshot_current ON COMMIT DROP AS
SELECT *
FROM rank.career_snapshot
WHERE id IN (
    SELECT DISTINCT ON ({_SERIES}, season) id
    FROM rank.career_snapshot
    ORDER BY {_SERIES}, season, captured_at DESC, id DESC
)
"""


def _with_lock_retry(operation: Callable[[], None]) -> None:
    """Run a lock-taking statement, retrying while Postgres refuses it the lock.

    See ``streamvis01_user_stream_visible.py`` for the full rationale; same technique as ``rankdedup01``.
    """
    bind = op.get_bind()
    bind.execute(sa.text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))

    for attempt in range(1, LOCK_ATTEMPTS + 1):
        savepoint = bind.begin_nested()
        try:
            operation()
        except OperationalError as exc:
            savepoint.rollback()
            if getattr(exc.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
                raise
            if attempt == LOCK_ATTEMPTS:
                raise
            time.sleep(LOCK_BACKOFF_SECONDS)
        else:
            savepoint.commit()
            return


def _lock_table() -> None:
    op.execute("SET LOCAL statement_timeout = 0")
    _with_lock_retry(lambda: op.execute("LOCK TABLE rank.career_snapshot IN ACCESS EXCLUSIVE MODE"))


def upgrade() -> None:
    _lock_table()
    op.execute(KEEP_NEWEST)
    op.execute("DROP INDEX rank.ix_career_snapshot_series_latest")
    op.execute("TRUNCATE rank.career_snapshot")
    op.execute(f"INSERT INTO rank.career_snapshot SELECT * FROM career_snapshot_current ORDER BY {_SERIES}, season")
    op.execute(
        "ALTER TABLE rank.career_snapshot ADD CONSTRAINT uq_career_snapshot_series "
        f"UNIQUE NULLS NOT DISTINCT ({_SERIES}, season)"
    )


def downgrade() -> None:
    # The rows the upgrade removed are gone: only the index comes back, and the table can hold a history again.
    _lock_table()
    op.execute("ALTER TABLE rank.career_snapshot DROP CONSTRAINT uq_career_snapshot_series")
    op.execute(
        "CREATE INDEX ix_career_snapshot_series_latest ON rank.career_snapshot "
        f"({_SERIES}, captured_at DESC, id DESC) INCLUDE (discipline, season, digest)"
    )
