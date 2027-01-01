"""A host's points per win, one number per game; and the rank a mix round moved each seat from.

Revision ID: mixpts01
Revises: reopen01

One number served every game, so a host who raised it for a Deadlock night raised it for Overwatch too. The backfill
gives each game the number its host last meant for it:

* the game of the host's newest recorded match, and any game they never applied points in, takes the current number;
* another game takes the points its newest pointed match applied.

A host with the knob off (NULL) gets nothing. ``points_per_win`` stays on the table, unread, for the release that is
still running while this one rolls out; the next one drops it.

``mix.round_member.rank_before`` starts empty: what the book held before an old round is not known.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "mixpts01"
down_revision: str | Sequence[str] | None = "reopen01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The games installed when this ran; a later one starts with its points off, and the mix page says so.
GAMES = ("deadlock", "lol", "marvel_rivals", "overwatch", "valorant")

BACKFILL = """
    WITH recorded AS (
        SELECT game.host_user_id AS user_id,
               game.discipline,
               round.points_per_win_applied AS applied,
               ROW_NUMBER() OVER (
                   PARTITION BY game.host_user_id ORDER BY encounter.confirmed_at DESC, encounter.id DESC
               ) AS newest,
               encounter.confirmed_at,
               encounter.id
        FROM mix.round AS round
        JOIN encounter.encounter AS encounter ON encounter.id = round.encounter_id
        JOIN mix.custom_game AS game ON game.id = encounter.custom_game_id
        WHERE game.host_user_id IS NOT NULL
    ),
    applied AS (
        SELECT DISTINCT ON (user_id, discipline) user_id, discipline, applied
        FROM recorded
        WHERE applied IS NOT NULL
        ORDER BY user_id, discipline, confirmed_at DESC, id DESC
    )
    UPDATE balancer.user_config AS config
    SET points_by_discipline = (
        SELECT jsonb_object_agg(
            installed.code,
            CASE WHEN latest.discipline = installed.code THEN config.points_per_win
                 ELSE COALESCE(applied.applied, config.points_per_win) END
        )
        FROM unnest(CAST(:games AS text[])) AS installed(code)
        LEFT JOIN recorded AS latest ON latest.user_id = config.user_id AND latest.newest = 1
        LEFT JOIN applied ON applied.user_id = config.user_id AND applied.discipline = installed.code
    )
    WHERE config.points_per_win > 0
"""


def upgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.add_column(
        "user_config",
        sa.Column("points_by_discipline", JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        schema="balancer",
    )
    op.get_bind().execute(sa.text(BACKFILL), {"games": list(GAMES)})
    op.add_column("round_member", sa.Column("rank_before", sa.Integer(), nullable=True), schema="mix")


def downgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.drop_column("round_member", "rank_before", schema="mix")
    op.drop_column("user_config", "points_by_discipline", schema="balancer")
