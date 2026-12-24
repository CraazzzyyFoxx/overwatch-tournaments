"""One notification per kind, key and recipient, held by a unique index.

Revision ID: remind02
Revises: remind01
Create Date: 2026-12-24 21:00:00.000000

``uq_notification_dedupe`` replaces the non-unique ``ix_notification_dedupe``, so reminders written by a tick on several
replicas cannot double. The duplicates the old check-then-insert let through are deleted first, keeping the oldest row.
Somebody who read any copy keeps the news read; a deletion is not carried over, because hiding a row its reader may still
want is worse than showing it once more.

Everything runs outside a transaction and CONCURRENTLY: the previous release reads and writes the bell meanwhile. It may
add a duplicate after the cleanup, which fails the build; the cleanup and the build are then tried again. A failed build
leaves an invalid index that still refuses duplicates and slows every write, so each attempt drops it first, and a re-run
after a failure at any step completes.

The downgrade does not bring the deleted duplicates back.
"""

from collections.abc import Sequence

from alembic import op
from sqlalchemy.exc import IntegrityError

revision: str = "remind02"
down_revision: str | Sequence[str] | None = "remind01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ATTEMPTS = 3

# One statement, because outside a transaction nothing else ties its parts together.
_DROP_DUPLICATES = """
    WITH duplicate AS MATERIALIZED (
        SELECT id, kept_id
        FROM (
            SELECT id, min(id) OVER (PARTITION BY kind, dedupe_key, recipient_auth_user_id, workspace_id) AS kept_id
            FROM notification
            WHERE dedupe_key IS NOT NULL
        ) AS keyed
        WHERE id <> kept_id
    ),
    carried AS (
        INSERT INTO notification_read (auth_user_id, notification_id, read_at)
        SELECT mark.auth_user_id, duplicate.kept_id, min(mark.read_at)
        FROM notification_read AS mark
        JOIN duplicate ON duplicate.id = mark.notification_id
        GROUP BY mark.auth_user_id, duplicate.kept_id
        ON CONFLICT DO NOTHING
    ),
    unmarked AS (
        DELETE FROM notification_read AS mark USING duplicate WHERE mark.notification_id = duplicate.id
    )
    DELETE FROM notification USING duplicate WHERE notification.id = duplicate.id
"""


def upgrade() -> None:
    with op.get_context().autocommit_block():
        for attempt in range(1, ATTEMPTS + 1):
            op.execute("DROP INDEX CONCURRENTLY IF EXISTS uq_notification_dedupe")
            op.execute(_DROP_DUPLICATES)
            try:
                op.execute(
                    "CREATE UNIQUE INDEX CONCURRENTLY uq_notification_dedupe "
                    "ON notification (kind, dedupe_key, recipient_auth_user_id, workspace_id) "
                    "NULLS NOT DISTINCT WHERE dedupe_key IS NOT NULL"
                )
                break
            except IntegrityError as exc:
                if attempt == ATTEMPTS:
                    raise RuntimeError(
                        f"uq_notification_dedupe: duplicate notifications were written during each of {ATTEMPTS} "
                        "builds. The old index is still in place; run the migration again when the site is quieter."
                    ) from exc
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS ix_notification_dedupe")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS ix_notification_dedupe")
        op.execute(
            "CREATE INDEX CONCURRENTLY ix_notification_dedupe "
            "ON notification (kind, dedupe_key) WHERE dedupe_key IS NOT NULL"
        )
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS uq_notification_dedupe")
