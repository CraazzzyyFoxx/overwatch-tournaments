"""The row locks a delete takes before its cascade reaches native statistics.

Call before deleting the root. Ingestion, a match edit and a reprocess take the same rows in this order, so a delete
waits for them (and they for it) instead of meeting them half way down the cascade.
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models

__all__ = ("lock_owner_delete",)


async def lock_owner_delete(
    session: AsyncSession,
    *,
    workspace_id: int | None = None,
    user_id: int | None = None,
    tournament_id: int | None = None,
    encounter_id: int | None = None,
    team_id: int | None = None,
    stage_id: int | None = None,
    stage_item_id: int | None = None,
) -> None:
    """Lock the root, then the tournaments, encounters, games, ingest jobs, matches and members the delete touches."""
    roots = (
        (models.Workspace, workspace_id),
        (models.User, user_id),
        (models.Tournament, tournament_id),
        (models.Encounter, encounter_id),
        (models.Team, team_id),
        (models.Stage, stage_id),
        (models.StageItem, stage_item_id),
    )
    selected = [(model, key) for model, key in roots if key is not None]
    if len(selected) != 1:
        raise ValueError("owner deletion requires exactly one root")
    model, key = selected[0]

    t, e, g, j, m, member = (
        models.Tournament,
        models.Encounter,
        models.EncounterGame,
        models.IngestJob,
        models.StatsMatch,
        models.WorkspaceMember,
    )
    never = sa.false()
    if workspace_id is not None:
        in_tournaments, in_encounters = t.workspace_id == workspace_id, e.workspace_id == workspace_id
        in_jobs, in_members = j.workspace_id == workspace_id, member.workspace_id == workspace_id
    else:
        in_tournaments = t.id == tournament_id if tournament_id is not None else never
        in_encounters = e.id == encounter_id if encounter_id is not None else never
        in_jobs = j.uploader_user_id == user_id if user_id is not None else never
        in_members = member.player_id == user_id if user_id is not None else never
    if stage_id is not None or stage_item_id is not None:
        position = models.BracketEncounter
        in_encounters = e.id.in_(
            sa.select(position.encounter_id).where(
                position.stage_id == stage_id if stage_id is not None else position.stage_item_id == stage_item_id
            )
        )
    tournaments = sa.select(t.id).where(in_tournaments)
    encounters = sa.select(e.id).where(sa.or_(in_encounters, e.tournament_id.in_(tournaments)))
    games = sa.select(g.id).where(g.encounter_id.in_(encounters))
    members = sa.select(member.id).where(in_members)
    of_team = (
        sa.select(models.StatsMatchTeam.match_id)
        .join(models.EncounterTeam, models.EncounterTeam.id == models.StatsMatchTeam.encounter_team_id)
        .where(models.EncounterTeam.team_id == team_id if team_id is not None else never)
    )
    jobs = sa.select(j.id).where(
        sa.or_(
            in_jobs,
            j.hint_tournament_id.in_(tournaments),
            j.hint_encounter_id.in_(encounters),
            j.hint_encounter_game_id.in_(games),
        )
    )
    matches = sa.select(m.id).where(
        sa.or_(
            m.workspace_id == workspace_id if workspace_id is not None else never,
            m.encounter_id.in_(encounters),
            m.id.in_(
                sa.select(models.StatsMatchPlayer.match_id).where(
                    models.StatsMatchPlayer.workspace_member_id.in_(members)
                )
            ),
            m.id.in_(of_team),
        )
    )
    for query in (sa.select(model.id).where(model.id == key), tournaments, encounters, games, jobs, matches, members):
        await session.execute(query.order_by(query.selected_columns[0]).with_for_update())
