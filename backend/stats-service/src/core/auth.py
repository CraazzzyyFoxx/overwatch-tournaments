"""Authentication dependencies for stats-service (DB-backed + service scopes).

Re-exports the ``shared.rbac.workspace_lookup`` getters stats-service's RPC handlers call.
"""

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.rbac.workspace_lookup import (
    get_encounter_workspace_id as _get_encounter_workspace_id,
)
from shared.rbac.workspace_lookup import (
    get_ingest_job_workspace_id as _get_ingest_job_workspace_id,
)
from shared.rbac.workspace_lookup import (
    get_tournament_workspace_id as _get_tournament_workspace_id,
)
from shared.rbac.workspace_lookup import (
    require_tournament_id_permission,
)
from shared.rbac.workspace_lookup import (
    require_workspace_permission as _require_workspace_permission,
)


async def captains_tournament_encounter(
    session: AsyncSession, user: models.AuthUser, *, tournament_id: int, encounter_id: int
) -> bool:
    """Whether this account captains a side of the tournament's encounter, as the pick-ban room resolves it: a
    team-backed seat through its team's live ``captain_id``, a seat without a team through its roster snapshot."""
    player_ids = sa.select(models.User.id).where(models.User.auth_user_id == user.id)
    seat = models.EncounterTeam
    member = models.EncounterTeamMember
    by_team = (
        sa.select(seat.id)
        .join(models.Team, models.Team.id == seat.team_id)
        .where(seat.encounter_id == encounter_id, seat.active.is_(True), models.Team.captain_id.in_(player_ids))
    )
    by_roster = (
        sa.select(seat.id)
        .join(member, member.encounter_team_id == seat.id)
        .join(models.WorkspaceMember, models.WorkspaceMember.id == member.workspace_member_id)
        .where(
            seat.encounter_id == encounter_id,
            seat.active.is_(True),
            seat.team_id.is_(None),
            member.active.is_(True),
            member.is_captain.is_(True),
            models.WorkspaceMember.player_id.in_(player_ids),
        )
    )
    in_tournament = sa.select(models.Encounter.id).where(
        models.Encounter.id == encounter_id, models.Encounter.tournament_id == tournament_id
    )
    return bool(await session.scalar(sa.select(in_tournament.exists() & (by_team.exists() | by_roster.exists()))))


__all__ = (
    "captains_tournament_encounter",
    "_require_workspace_permission",
    "_get_tournament_workspace_id",
    "_get_encounter_workspace_id",
    "_get_ingest_job_workspace_id",
    "require_tournament_id_permission",
)
