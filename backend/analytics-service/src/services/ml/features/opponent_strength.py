"""Team strength before a tournament starts, from the OpenSkill replay of the tournaments before it."""

from __future__ import annotations

import typing

import pandas as pd
from openskill.models import PlackettLuce
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.analytics_exports import analytics_exports
from src.domain.ratings import get_id_role, get_plackett_luce, prepare_openskill_data
from src.services.analytics.service import analytics_service

__all__ = ("snapshot_pre_tournament_team_mu",)


async def snapshot_pre_tournament_team_mu(
    session: AsyncSession,
    tournament_id: int,
    *,
    discipline: str,
    workspace_id: int | None = None,
    workspace_ids: typing.Sequence[int] | None = None,
    look_back: int = 10,
) -> pd.DataFrame:
    """Return one row per team of ``tournament_id`` with the team-average
    OpenSkill ``mu`` as it stands *before the tournament starts*.

    The replay covers
    the ``look_back`` window up to but **excluding** ``tournament_id`` itself, so
    nothing that happens inside the tournament being forecast leaks into its own
    strength estimate. Rosters with no rated history still get a rating:
    :func:`prepare_openskill_data` seeds every team player from their
    registration rank (the model's default mu when unranked).

    Output columns: ``team_id``, ``avg_mu``, ``max_mu``, ``min_mu``, ``std_mu``
    plus per-role means ``tank_mu`` / ``damage_mu`` / ``support_mu`` (NaN when
    the roster has no rated player on that role) — the roster average hides a
    weak tank behind strong supports, and role gaps are how a balanced-looking
    team actually loses.

    Deliberately uncached, unlike the other frame builders: this frame exists
    for tournaments whose rosters are still being assembled, where a TTL'd
    snapshot would forecast a field that has since changed.
    """
    exports = analytics_exports(discipline)
    teams = await analytics_service.get_teams_with_players(session, tournament_id)
    if not teams:
        return exports.summarize_team_strength([], {}, rating_key=get_id_role)

    window_ids = await analytics_service.lookback_tournament_ids(
        session,
        tournament_id,
        look_back,
        workspace_id=workspace_id,
        workspace_ids=workspace_ids,
        discipline=discipline,
    )
    history = [
        encounter
        for encounter in await analytics_service.get_matches_for_tournaments(
            session,
            window_ids,
            workspace_id=workspace_id,
            workspace_ids=workspace_ids,
            discipline=discipline,
        )
        if encounter.tournament_id != tournament_id
    ]

    pl: PlackettLuce = get_plackett_luce()
    # ``prepare_openskill_data`` ignores its ``df`` argument entirely; it needs
    # only the replay encounters plus the rosters to seed unrated players.
    rosters = await analytics_service.get_rosters(session, history)
    _, players_rating, _ = prepare_openskill_data(pd.DataFrame(), pl, teams, history, rosters)
    return exports.summarize_team_strength(teams, players_rating, rating_key=get_id_role)
