"""Delete the ``smurf`` marks: the low-rank estimate replaced the detector that wrote them.

Revision ID: underrate01
Revises: impactv301

The rows are derived. The reviewers' answers in ``analytics.anomaly_feedback`` stay.
An old worker writes them again: hold ``analytics-worker`` first (``analytics-service/docs/runbook-shift-recompute.md``).
"""

from collections.abc import Sequence

from alembic import op

revision: str = "underrate01"
down_revision: str | Sequence[str] | None = "impactv301"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("DELETE FROM analytics.player_anomaly WHERE kind = 'smurf'")


def downgrade() -> None:
    """Nothing to restore: the previous release rebuilds them with ``backfill --models player_anomalies``."""
