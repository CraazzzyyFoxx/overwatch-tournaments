"""Play sessions, their owner's visibility switch, and the plain season number of a rank.

Revision ID: playsess01
Revises: careercur01
Create Date: 2026-12-24 00:00:00.000000

``rank.play_session`` keeps what an account played between two reads of its career. ``careercur01`` dropped the history
the totals had, so from now on the collector stores the difference itself: a row only when finished games were added,
about 275 a day. The table starts empty; ``scripts/backfill_play_sessions.py`` fills it from the last dump made before
``careercur01``.

``rank.account_profile.career_read_at`` is the read a session starts from: the last one that saw the career itself, not
only the profile. It starts as the last read of every open profile.

``players.user.sessions_visible`` lets a player show their sessions on their profile. ``server_default='false'``: a
session says when somebody plays, which no public page has said so far, so showing it is the owner's explicit act.

``rank.rank_snapshot.season`` held Blizzard's label of the 6v6 mini-season of season 26, ``2666``. The number identifies
no row there and is only shown, so the rows get the season's own number; the collector writes it from now on. The label
stays in ``rank.career_snapshot``, where it tells two sets of counters apart.
"""

import time
from collections.abc import Callable, Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import OperationalError

revision: str = "playsess01"
down_revision: str | Sequence[str] | None = "careercur01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

LOCK_NOT_AVAILABLE = "55P03"
LOCK_TIMEOUT = "3s"
LOCK_ATTEMPTS = 40
LOCK_BACKOFF_SECONDS = 6.0


def _with_lock_retry(operation: Callable[[], None]) -> None:
    """Run ``operation``, retrying while Postgres refuses it a lock. A refused attempt gives back every lock it had.

    See ``streamvis01_user_stream_visible.py`` for the full rationale; same table, same technique.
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


def _add() -> None:
    op.create_table(
        "play_session",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("discipline", sa.String(length=32), nullable=False),
        sa.Column(
            "social_account_id",
            sa.BigInteger(),
            sa.ForeignKey("players.social_account.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("platform", sa.String(length=16), nullable=True),
        sa.Column("queue", sa.String(length=16), nullable=True),
        sa.Column("season", sa.Integer(), nullable=True),
        sa.Column("previous_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("captured_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("games", sa.Integer(), nullable=False),
        sa.Column("won", sa.Integer(), nullable=False),
        sa.Column("lost", sa.Integer(), nullable=False),
        sa.Column("seconds", sa.Integer(), nullable=False),
        sa.Column("characters", JSONB(), nullable=False),
        sa.Column("records", JSONB(), nullable=False),
        sa.UniqueConstraint(
            "social_account_id",
            "ended_at",
            "platform",
            "queue",
            "season",
            name="uq_play_session",
            postgresql_nulls_not_distinct=True,
        ),
        schema="rank",
    )
    op.add_column("account_profile", sa.Column("career_read_at", sa.DateTime(timezone=True)), schema="rank")
    op.execute("UPDATE rank.account_profile SET career_read_at = fetched_at WHERE is_public")
    # Last: from here to the commit nobody reads players."user".
    op.add_column(
        "user",
        sa.Column("sessions_visible", sa.Boolean(), server_default="false", nullable=False),
        schema="players",
    )


def _drop() -> None:
    op.drop_table("play_session", schema="rank")
    op.drop_column("account_profile", "career_read_at", schema="rank")
    op.drop_column("user", "sessions_visible", schema="players")


def upgrade() -> None:
    # Outside the retried part: rows nobody else writes.
    op.execute(
        "UPDATE rank.rank_snapshot SET season = season / 100 "
        "WHERE discipline = 'overwatch' AND season > 1000 AND season % 100 = 66"
    )
    _with_lock_retry(_add)


def downgrade() -> None:
    # The mini-season's label is not put back: nothing tells its rows from season 26's own any more.
    _with_lock_retry(_drop)
