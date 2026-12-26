"""Take the organizer's reads from the roles every participant and every account holds.

Revision ID: playerread01
Revises: pbformat01
Create Date: 2026-12-27 12:00:00.000000

``player`` (and ``host``/``caster``, built on it) could read the registration queue with organizers-only answers,
members' emails, a rival team's draft fit, the pre-game rooms board and hidden tournaments. The catalog no longer grants that, but it
reaches existing workspaces only at their next role grant, so the rows go here. The global ``user`` role is not in
the catalog at all; its grants applied to every workspace.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "playerread01"
down_revision: str | Sequence[str] | None = "pbformat01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ORGANIZER_READS = (
    "tournament.read",
    "stage.read",
    "workspace_member.read",
    "user.read",
    "team.read",
    "player.read",
    "match.read",
    "registration_form.read",
    "registration.read",
    "registration_status.read",
    "balancer.read",
    "log.read",
    "discord_channel.read",
    "challonge.read",
)
# (role, belongs to a workspace, what it loses)
_REVOKED = (
    ("player", True, _ORGANIZER_READS),
    ("host", True, _ORGANIZER_READS),
    # The broadcast panel picks its match from the rooms board.
    ("caster", True, tuple(name for name in _ORGANIZER_READS if name != "match.read")),
    ("user", False, _ORGANIZER_READS),
)


def upgrade() -> None:
    for role, scoped, names in _REVOKED:
        op.execute(
            sa.text(
                """
                DELETE FROM auth.role_permissions rp
                USING auth.roles r, auth.permissions p
                WHERE r.id = rp.role_id AND p.id = rp.permission_id
                  AND r.is_system AND r.name = :role AND (r.workspace_id IS NOT NULL) = :scoped
                  AND p.name IN :names
                """
            ).bindparams(
                sa.bindparam("names", value=list(names), expanding=True),
                role=role,
                scoped=scoped,
            )
        )


def downgrade() -> None:
    """Nothing: the older code works without these grants, and putting them back would reopen the leak."""
