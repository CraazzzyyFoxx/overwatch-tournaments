"""Play sessions are public until their player hides them.

Revision ID: sessvis01
Revises: playsess01
Create Date: 2026-12-24 15:00:00.000000

``playsess01`` added ``players.user.sessions_visible`` off, so nobody's sessions showed before their player turned the
switch on. The platform's owner decided the other way round: they show for everybody, the players already here included,
and hiding them is the player's act.

The column cannot tell a player who turned the switch on and off again from one who never touched it, so this opens both.
Whoever hid their sessions before this ran is put back by hand: ``docs/releases/2026-12-24-sessions-public.md``.
"""

import time
from collections.abc import Callable, Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.exc import OperationalError

revision: str = "sessvis01"
down_revision: str | Sequence[str] | None = "playsess01"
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


def _show_by_default(visible: str) -> None:
    op.alter_column("user", "sessions_visible", schema="players", server_default=visible)
    op.execute(f'UPDATE players."user" SET sessions_visible = {visible} WHERE sessions_visible <> {visible}')


def upgrade() -> None:
    _with_lock_retry(lambda: _show_by_default("true"))


def downgrade() -> None:
    # Closes the sessions of everybody, also of a player who wanted them shown: the safe side of what cannot be told.
    _with_lock_retry(lambda: _show_by_default("false"))
