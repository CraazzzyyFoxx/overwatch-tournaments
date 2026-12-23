"""``stats.stat_def.slot``: every stat's permanent place in the packed observation arrays.

Revision ID: statslot01
Revises: pghot01

The next revision packs all stats of one player in one match into one ``values`` array. This one numbers the stats of
each game, most observed first, so that the arrays are short and have no gaps, and adds ``stats.match_team.values``
for the teams' own stats.

The number is what gives a stored value its meaning, and an array element cannot have the foreign key that
``stats.fact.stat_id`` had. The trigger takes its place: a new stat gets the next free number of its game, no row is ever
renumbered, and none is deleted while its game has matches, so a number cannot come to mean another stat.

Its own revision, committed before the packing starts: both ``ALTER``s take an exclusive lock on tables every
statistics read uses, for milliseconds here and for minutes there.
"""

import time
from collections.abc import Callable, Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.exc import OperationalError

revision: str = "statslot01"
down_revision: str | Sequence[str] | None = "pghot01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

LOCK_NOT_AVAILABLE = "55P03"
LOCK_TIMEOUT = "3s"
LOCK_ATTEMPTS = 40
LOCK_BACKOFF_SECONDS = 6.0


def _with_lock_retry(operation: Callable[[], None]) -> None:
    """Run a lock-taking statement, retrying while Postgres refuses it the lock (same technique as ``rankdedup01``)."""
    bind = op.get_bind()
    bind.execute(sa.text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
    for attempt in range(1, LOCK_ATTEMPTS + 1):
        savepoint = bind.begin_nested()
        try:
            operation()
        except OperationalError as exc:
            savepoint.rollback()
            if getattr(exc.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE or attempt == LOCK_ATTEMPTS:
                raise
            time.sleep(LOCK_BACKOFF_SECONDS)
        else:
            savepoint.commit()
            return


def _lock_tables() -> None:
    """NOWAIT: readers take these two in either order, so waiting for one while holding the other can deadlock."""
    op.execute("LOCK TABLE stats.stat_def, stats.match_team IN ACCESS EXCLUSIVE MODE NOWAIT")


def _number_stats() -> None:
    _lock_tables()
    op.execute('ALTER TABLE stats.match_team ADD COLUMN "values" DOUBLE PRECISION[]')
    op.execute("ALTER TABLE stats.stat_def ADD COLUMN slot SMALLINT")
    op.execute(
        """
        UPDATE stats.stat_def d SET slot = n.slot
        FROM (SELECT s.id, row_number() OVER (PARTITION BY s.discipline ORDER BY coalesce(u.facts, 0) DESC, s.id) AS slot
              FROM stats.stat_def s LEFT JOIN stat_use u ON u.stat_id = s.id) n
        WHERE n.id = d.id
        """
    )
    op.execute(
        "ALTER TABLE stats.stat_def ALTER COLUMN slot SET NOT NULL, "
        "ADD CONSTRAINT uq_stat_def_slot UNIQUE (discipline, slot)"
    )


def upgrade() -> None:
    op.execute("SET LOCAL statement_timeout = 0")
    # Counted before any lock: it reads the whole fact table.
    op.execute(
        "CREATE TEMPORARY TABLE stat_use ON COMMIT DROP AS "
        "SELECT stat_id, count(*) AS facts FROM stats.fact WHERE segment = 0 GROUP BY stat_id"
    )
    _with_lock_retry(_number_stats)
    op.execute(
        """
        CREATE FUNCTION stats.stat_def_slot() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF TG_OP = 'INSERT' THEN
            SELECT coalesce(max(d.slot), 0) + 1 INTO NEW.slot
            FROM stats.stat_def d WHERE d.discipline = NEW.discipline;
            RETURN NEW;
          ELSIF TG_OP = 'UPDATE' AND NEW.slot = OLD.slot AND NEW.discipline = OLD.discipline THEN
            RETURN NEW;
          ELSIF TG_OP = 'DELETE' THEN
            -- Waits for matches being written now: the first match of a game may already hold an array with this slot.
            LOCK TABLE stats.match IN SHARE MODE;
            IF NOT EXISTS (SELECT 1 FROM stats.match m WHERE m.discipline = OLD.discipline) THEN
              RETURN OLD;
            END IF;
          END IF;
          RAISE EXCEPTION 'stat % of % keeps its slot: stored values arrays refer to it', OLD.code, OLD.discipline
            USING HINT = 'Retire a stat with active = false.';
        END $$
        """
    )
    op.execute(
        "CREATE TRIGGER stat_def_slot BEFORE INSERT OR UPDATE OR DELETE ON stats.stat_def "
        "FOR EACH ROW EXECUTE FUNCTION stats.stat_def_slot()"
    )


def _drop_slots() -> None:
    _lock_tables()
    op.execute("DROP TRIGGER stat_def_slot ON stats.stat_def")
    op.execute("DROP FUNCTION stats.stat_def_slot()")
    op.execute("ALTER TABLE stats.stat_def DROP COLUMN slot")
    op.execute('ALTER TABLE stats.match_team DROP COLUMN "values"')


def downgrade() -> None:
    _with_lock_retry(_drop_slots)
