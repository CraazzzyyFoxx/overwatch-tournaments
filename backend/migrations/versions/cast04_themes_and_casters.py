"""The package for streamers: who casts, and a theme a tournament wears as it is.

Revision ID: cast04
Revises: finish01
Create Date: 2026-12-26 12:00:00.000000

Only two columns are added, one nullable and one with a constant default: no table is rewritten.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "cast04"
down_revision: str | Sequence[str] | None = "finish01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ONE_LOOK = "ck_stream_cast_tournament_style_one_look"


def upgrade() -> None:
    # Every page in OBS reads the state: whoever holds the table must not have them all queue behind this.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.add_column(
        "cast_state",
        sa.Column(
            "casters", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'[]'::jsonb"), nullable=False
        ),
        schema="stream",
    )
    op.add_column("cast_tournament_style", sa.Column("theme", sa.String(length=16), nullable=True), schema="stream")
    op.create_check_constraint(ONE_LOOK, "cast_tournament_style", "theme IS NULL OR style_id IS NULL", schema="stream")


#: What the older style document does not know is dropped, and a scene it requires but the style leaves to its theme is
#: an empty one. Colours, fonts and sizes are replaced by key: ``text``, ``name`` and ``id`` are the organizer's own
#: words, and a quote inside them is escaped, so nothing in them looks like a key.
OLDER_DOCUMENTS = r"""
UPDATE stream.cast_style
SET document = regexp_replace(
    regexp_replace(
        regexp_replace(
            jsonb_set(
                document - 'theme',
                '{scenes}',
                '{
                    "match": {"layers": []},
                    "rosters": {"layers": []},
                    "bans": {"layers": []},
                    "bracket": {"layers": []},
                    "pause": {"layers": []}
                }'::jsonb || (
                    SELECT coalesce(
                        jsonb_object_agg(
                            scene.key,
                            jsonb_set(
                                scene.value - 'backdrop',
                                '{layers}',
                                (
                                    SELECT coalesce(
                                        jsonb_agg(
                                            CASE layer.value ->> 'type'
                                                WHEN 'roster' THEN layer.value - '{look,gap,row,gray}'::text[]
                                                ELSE layer.value
                                            END #- '{box,mirror}' #- '{style,glow}'
                                            ORDER BY layer.ordinality
                                        ),
                                        '[]'
                                    )
                                    FROM jsonb_array_elements(scene.value -> 'layers') WITH ORDINALITY AS layer
                                    WHERE layer.value ->> 'type' NOT IN ('casters', 'teams')
                                )
                            )
                        ),
                        '{}'
                    )
                    FROM jsonb_each(document -> 'scenes') AS scene
                    WHERE scene.key NOT IN ('casters', 'teams', 'soon') AND jsonb_typeof(scene.value) = 'object'
                )
            )::text,
            '"(?!text"|name"|id")([a-z_]+)": "(a|b|event|focus)-ink"',
            '"\1": "#ffffff"',
            'g'
        ),
        '"font": "(wide|slim)"',
        '"font": "onest"',
        'g'
    ),
    '"size": (60[1-9]|6[1-9][0-9]|[7-9][0-9]{2}|[0-9]{4,})',
    '"size": 600',
    'g'
)::jsonb
"""


def downgrade() -> None:
    op.execute("UPDATE stream.cast_state SET scene = NULL, scene_at = NULL WHERE scene IN ('casters', 'teams', 'soon')")
    op.execute(OLDER_DOCUMENTS)
    # A tournament that wore a theme is left with the platform's template, the nearest the older code can draw.
    op.drop_constraint(ONE_LOOK, "cast_tournament_style", schema="stream", type_="check")
    op.drop_column("cast_tournament_style", "theme", schema="stream")
    op.drop_column("cast_state", "casters", schema="stream")
