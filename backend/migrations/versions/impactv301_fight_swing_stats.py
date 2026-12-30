"""impact_v3: register the decisive kills stats before a worker writes them.

Revision ID: impactv301
Revises: lobbynum01

``app-svc`` projects the stat vocabulary when it starts, and the stats worker restarts before it. In between the worker
rejects every log with a stat that has no active row, so the two rows come with the migration. The projection finds the
same values later and changes nothing.

The previous release retires both stats when it starts after a rollback, so the upgrade also reactivates rows it finds;
they keep their id and slot. The ``impact_v2`` baselines stay for that release to read.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "impactv301"
down_revision: str | Sequence[str] | None = "lobbynum01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        INSERT INTO stats.stat_def (discipline, code, name, value_format, aggregation, stat_group, sort_order)
        SELECT d.code, v.code, v.name, 'decimal', v.aggregation, 'impact', v.sort_order
        FROM catalog.discipline d
        CROSS JOIN (VALUES ('fight_swing', 'Decisive kills', 'sum', 68),
                           ('contrib_fight_swing', 'Impact: decisive kills', 'avg', 69))
                   AS v (code, name, aggregation, sort_order)
        WHERE d.code = 'overwatch'
        ORDER BY v.sort_order
        ON CONFLICT (discipline, code) DO UPDATE SET active = true
        """
    )


def downgrade() -> None:
    """Keeps both rows: ``stat_def_slot`` refuses to delete a stat of a game that has matches."""
