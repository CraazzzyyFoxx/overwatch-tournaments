"""Let an account make a second podium prediction for a tournament, between the group and the playoff.

Revision ID: predict02
Revises: factdrop01

``round`` joins both unique keys. A row written without it is a first prediction, so the previous release keeps
writing beside this one. It reads every row as a first prediction, though, and shows and scores it as one:

* release this while no second window is open, so that no second prediction is made beside the old copies;
* once any second prediction exists, rolling the code back is wrong whether a window is open or not, and the downgrade
  deletes the second predictions. Fix forward, or copy the rows with ``round = 2`` aside first.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "predict02"
down_revision: str | Sequence[str] | None = "factdrop01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _unique_keys(*key: str) -> None:
    for name, last in (("uq_prediction_user_place", "place"), ("uq_prediction_user_team", "team_id")):
        op.drop_constraint(name, "prediction", schema="tournament", type_="unique")
        op.create_unique_constraint(name, "prediction", [*key, last], schema="tournament")


def upgrade() -> None:
    # The table is locked while its two keys are rebuilt over a few hundred rows; fail fast rather than queue behind.
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.add_column(
        "prediction",
        sa.Column("round", sa.SmallInteger(), server_default=sa.text("1"), nullable=False),
        schema="tournament",
    )
    _unique_keys("tournament_id", "auth_user_id", "round")


def downgrade() -> None:
    """The narrower keys hold one prediction per account: the second ones go."""
    op.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
    op.execute("DELETE FROM tournament.prediction WHERE round <> 1")
    _unique_keys("tournament_id", "auth_user_id")
    op.drop_column("prediction", "round", schema="tournament")
