"""Marvel Rivals: its ``catalog.discipline`` row and rank collector settings.

Revision ID: marvelrivals01
Revises: rankcareer03
Create Date: 2026-12-20 00:00:00.000000

The downgrade removes the discipline row too, which a database that already holds Marvel Rivals data refuses
(foreign keys): that data is never dropped silently.
"""

from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "marvelrivals01"
down_revision: str | Sequence[str] | None = "rankcareer03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SETTINGS_KEY = "marvel_rivals.rank_collection"
DEFAULTS = {
    "enabled": True,
    "interval_seconds": 21600,
    "batch_size": 50,
    "rate_limit_per_minute": 15,  # half of MARVEL_RIVALS_REQUESTS_PER_MINUTE's default 30; the admin form shows it
    "scope": "registrations_only",
    "auto_pace": True,
    "jitter_fraction": 0.15,
    "max_per_tick": None,
    "extra_accounts_per_registration": 0,
    "max_consecutive_failures": 5,
    "backoff_base_seconds": 60,
}


def upgrade() -> None:
    op.execute(
        "INSERT INTO catalog.discipline (code, name) VALUES ('marvel_rivals', 'Marvel Rivals') "
        "ON CONFLICT (code) DO NOTHING"
    )
    op.get_bind().execute(
        sa.text(
            "INSERT INTO settings (key, value) VALUES (:key, CAST(:value AS json)) ON CONFLICT (key) DO NOTHING"
        ).bindparams(key=SETTINGS_KEY, value=json.dumps(DEFAULTS))
    )


def downgrade() -> None:
    op.get_bind().execute(sa.text("DELETE FROM settings WHERE key = :key").bindparams(key=SETTINGS_KEY))
    op.execute("DELETE FROM catalog.discipline WHERE code = 'marvel_rivals'")
