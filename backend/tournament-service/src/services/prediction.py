"""Podium predictions: who may be predicted, until when, and what a prediction earned.

Nothing derived is stored. Whether the predictions are open follows from the formations and the matches, the points
from ``tournament.participant_result``, both on every read: a corrected result moves the table by itself.

A pick counts only while its team is one of the predicted ones, so a second formation empties the predictions made on
the first one's teams.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Sequence
from typing import NamedTuple

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import http_status as status
from shared.core.enums import EncounterStatus, FlowNodeKind, FlowNodeStatus, FlowUnit, TournamentStatus
from shared.core.errors import ApiExc, ApiHTTPException
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.pagination import Paginated
from shared.disciplines import DISCIPLINES
from shared.domain.flow.validate import resolve_units
from shared.repository import PredictionRepository
from shared.schemas.identity import PersonDisplayRead
from shared.services.encounter.participants import all_seats_ready
from shared.services.flow_queries import formation_teams
from shared.services.person_display import load_person_displays
from shared.services.tournament.visibility import can_view_workspace_tournaments
from src.schemas.prediction import (
    MyPrediction,
    PredictionLeaderboardQueryParams,
    PredictionPick,
    PredictionShare,
    PredictionState,
    TournamentPredictionRow,
    TournamentPredictions,
    WorkspacePredictionRow,
)

__all__ = ("PredictionService", "Settled", "prediction_service")

_EXACT_POINTS = {1: 5, 2: 3, 3: 2}
_MISPLACED_POINTS = 1
_EMAIL = re.compile(r"[^\s@]@[^\s@]+\.[^\s@]")


class Settled(NamedTuple):
    auth_user_id: int
    points: int
    rank: int


class _Standing(NamedTuple):
    state: PredictionState
    team_ids: list[int]

    @property
    def places(self) -> int:
        return min(len(_EXACT_POINTS), len(self.team_ids))


def _predicted_team() -> sa.ColumnElement[bool]:
    """``Team`` is one of its tournament's predicted teams: the output of the formation completed last. Without
    formations every team is tournament-wide, which the same output includes."""
    node = models.FlowNode
    last_formation = (
        sa.select(node.id)
        .where(
            node.tournament_id == models.Team.tournament_id,
            node.kind == FlowNodeKind.FORMATION,
            node.status == FlowNodeStatus.COMPLETED,
        )
        .order_by(node.completed_at.desc().nulls_last(), node.id.desc())
        .limit(1)
        .correlate(models.Team)
        .scalar_subquery()
    )
    return formation_teams(last_formation)


def _match_started() -> sa.ColumnElement[bool]:
    """``Encounter`` has started, or its outcome was once known. ``result_audit`` outlives a cancelled result, so a
    reset never reopens the predictions; one captain's readiness is not a start, or one captain could close them."""
    encounter, room, audit = models.Encounter, models.PickBanSession, models.EncounterResultAudit
    return sa.or_(
        encounter.started_at.is_not(None),
        encounter.status == EncounterStatus.COMPLETED,
        sa.exists().where(room.encounter_id == encounter.id, room.started_at.is_not(None)).correlate(encounter),
        sa.exists().where(audit.encounter_id == encounter.id).correlate(encounter),
        all_seats_ready(),
    )


def _matches_of(team_ids: Sequence[int]) -> sa.ColumnElement[bool]:
    seat = models.EncounterTeam
    return models.Encounter.id.in_(sa.select(seat.encounter_id).where(seat.team_id.in_(team_ids)))


def _final_places(scope: sa.ColumnElement[bool]) -> sa.Subquery:
    """``(tournament_id, team_id, place)``: each predicted team's final place in the finished tournaments of ``scope``.

    A place two teams share is both teams' place.
    """
    result = models.ParticipantResult
    return (
        sa.select(
            result.tournament_id, result.final_team_id.label("team_id"), sa.func.min(result.placement).label("place")
        )
        .join(models.Tournament, models.Tournament.id == result.tournament_id)
        .join(models.Team, models.Team.id == result.final_team_id)
        .where(scope, models.Tournament.is_finished.is_(True), result.placement.is_not(None), _predicted_team())
        .group_by(result.tournament_id, result.final_team_id)
        .subquery("final_places")
    )


def _scored_picks(scope: sa.ColumnElement[bool]) -> sa.Subquery:
    """Every live pick of the tournaments of ``scope`` with its points: the one definition of what a pick earns."""
    pick, final = models.Prediction, _final_places(scope)
    points = sa.case(
        (final.c.place == pick.place, sa.case(_EXACT_POINTS, value=pick.place)),
        (final.c.place <= len(_EXACT_POINTS), _MISPLACED_POINTS),
        else_=0,
    )
    return (
        sa.select(
            pick.tournament_id,
            pick.auth_user_id,
            pick.place,
            pick.team_id,
            points.label("points"),
            sa.and_(pick.place == 1, sa.func.coalesce(final.c.place == 1, sa.false())).label("champion"),
        )
        .join(models.Tournament, models.Tournament.id == pick.tournament_id)
        .join(models.Team, models.Team.id == pick.team_id)
        .outerjoin(final, final.c.team_id == pick.team_id)
        .where(scope, _predicted_team())
        .subquery("scored_picks")
    )


def _ranked(picks: sa.Subquery) -> sa.Subquery:
    """One row per person over ``picks``, equal points sharing a rank."""
    points = sa.func.sum(picks.c.points)
    return (
        sa.select(
            picks.c.auth_user_id,
            points.label("points"),
            sa.func.rank().over(order_by=points.desc()).label("rank"),
            sa.func.count(picks.c.tournament_id.distinct()).label("tournaments"),
            sa.func.count().filter(picks.c.champion).label("champions"),
        )
        .group_by(picks.c.auth_user_id)
        .subquery("ranked")
    )


def _without_email(auth_user_id: int, person: PersonDisplayRead) -> PersonDisplayRead:
    """An account older than the username rule may be named by its e-mail address, and a player provisioned from it
    too; no part of the address is shown."""
    if _EMAIL.search(person.name) or _EMAIL.search(person.canonical or ""):
        return PersonDisplayRead.build(canonical=None, snapshot=f"user{auth_user_id}")
    return person


def _conflict() -> ApiHTTPException:
    return ApiHTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=[ApiExc(code="predictions_closed", msg="Predictions for this tournament are not open")],
    )


class PredictionService:
    def __init__(self, *, repo: PredictionRepository = PredictionRepository()) -> None:
        self.repo = repo

    async def read(self, session: AsyncSession, tournament_id: int, viewer_id: int | None) -> TournamentPredictions:
        state, team_ids = standing = await self._standing(session, tournament_id)
        if state == "unavailable":
            return TournamentPredictions(state=state, places=0, team_ids=[], total=0, mine=None, shares=[])
        picks = _scored_picks(models.Tournament.id == tournament_id)
        total = await session.scalar(sa.select(sa.func.count(picks.c.auth_user_id.distinct())))
        mine = await self._mine(session, picks, viewer_id, state) if viewer_id is not None else None
        shares = None
        if state != "open" or mine is not None:
            count = sa.func.count().label("count")
            rows = await session.execute(
                sa.select(picks.c.place, picks.c.team_id, count)
                .group_by(picks.c.place, picks.c.team_id)
                .order_by(picks.c.place, count.desc(), picks.c.team_id)
            )
            shares = [PredictionShare(place=place, team_id=team_id, count=n) for place, team_id, n in rows]
        return TournamentPredictions(
            state=state, places=standing.places, team_ids=team_ids, total=total or 0, mine=mine, shares=shares
        )

    async def save(self, session: AsyncSession, tournament_id: int, auth_user_id: int, team_ids: Sequence[int]) -> None:
        """Replace the account's prediction while the predictions are open. Commits.

        ``FOR SHARE`` on the tournament holds off every node move (they take it ``FOR NO KEY UPDATE``), so the
        predicted teams stay put; ``FOR SHARE`` on their matches holds off readiness, pick-ban and result writes (all
        lock or update the encounter row), so none of them starts between the check and the commit. Shared, so people
        saving at once do not queue; tournament before encounters, the order every other writer uses.
        """
        await session.execute(
            sa.select(models.Tournament.id).where(models.Tournament.id == tournament_id).with_for_update(read=True)
        )
        standing = await self._standing(session, tournament_id)
        if standing.state != "open":
            raise _conflict()
        await session.execute(
            sa.select(models.Encounter.id)
            .where(_matches_of(standing.team_ids))
            .order_by(models.Encounter.id)
            .with_for_update(read=True)
        )
        # Again under the locks: a match may have started while this waited for them.
        if await self._started(session, standing.team_ids):
            raise _conflict()
        if (
            len(team_ids) != standing.places
            or len(set(team_ids)) != len(team_ids)
            or not set(team_ids) <= set(standing.team_ids)
        ):
            raise ApiHTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=[
                    ApiExc(
                        code="invalid_prediction",
                        msg=f"Pick {standing.places} different teams of this tournament",
                        field="team_ids",
                    )
                ],
            )
        await self.repo.replace(session, tournament_id=tournament_id, auth_user_id=auth_user_id, team_ids=team_ids)
        await session.commit()

    async def leaderboard(
        self, session: AsyncSession, tournament_id: int, params: PredictionLeaderboardQueryParams
    ) -> Paginated[TournamentPredictionRow]:
        state, _team_ids = await self._standing(session, tournament_id)
        if state in ("unavailable", "open"):
            return Paginated(page=params.page, per_page=params.per_page, total=0, results=[])
        finished = state == "finished"
        picks = _scored_picks(models.Tournament.id == tournament_id)
        ranked = _ranked(picks)
        totals = {
            user_id: (rank, points)
            for user_id, rank, points in await session.execute(
                sa.select(ranked.c.auth_user_id, ranked.c.rank, ranked.c.points)
            )
        }
        discipline, workspace_id = (
            await session.execute(
                sa.select(models.Tournament.discipline, models.Tournament.workspace_id).where(
                    models.Tournament.id == tournament_id
                )
            )
        ).one()
        # shortcut: every page names everybody, to sort by the shown name; page in SQL once a tournament draws thousands
        people = await self._people(session, totals, discipline=discipline, workspace_id=workspace_id)
        order = sorted(
            totals,
            key=lambda user_id: (totals[user_id][0] if finished else 0, people[user_id].name.casefold(), user_id),
        )
        page = order[(params.page - 1) * params.per_page :][: params.per_page]
        chosen: defaultdict[int, list[PredictionPick]] = defaultdict(list)
        for user_id, place, team_id, points in await session.execute(
            sa.select(picks.c.auth_user_id, picks.c.place, picks.c.team_id, picks.c.points)
            .where(picks.c.auth_user_id.in_(page))
            .order_by(picks.c.place)
        ):
            chosen[user_id].append(PredictionPick(place=place, team_id=team_id, points=points if finished else None))
        return Paginated(
            page=params.page,
            per_page=params.per_page,
            total=len(totals),
            results=[
                TournamentPredictionRow(
                    rank=totals[user_id][0] if finished else None,
                    person=people[user_id],
                    points=totals[user_id][1] if finished else None,
                    picks=chosen[user_id],
                )
                for user_id in page
            ],
        )

    async def workspace_leaderboard(
        self,
        session: AsyncSession,
        viewer: models.AuthUser | None,
        workspace_id: int,
        params: PredictionLeaderboardQueryParams,
    ) -> Paginated[WorkspacePredictionRow]:
        hidden = await session.scalar(sa.select(models.Workspace.is_hidden).where(models.Workspace.id == workspace_id))
        if hidden is None or not can_view_workspace_tournaments(viewer, workspace_id, hidden):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")
        scope = sa.and_(models.Tournament.workspace_id == workspace_id, models.Tournament.is_hidden.is_(False))
        # Only tournaments with final places: the ones whose own page reads ``finished``.
        picks = _scored_picks(sa.and_(scope, models.Tournament.id.in_(sa.select(_final_places(scope).c.tournament_id))))
        ranked = _ranked(picks)
        total = await session.scalar(sa.select(sa.func.count()).select_from(ranked))
        rows = (
            await session.execute(
                sa.select(ranked)
                .order_by(ranked.c.rank, ranked.c.auth_user_id)
                .limit(params.per_page)
                .offset((params.page - 1) * params.per_page)
            )
        ).all()
        # A community may play several games, so a player goes by the canonical name (docs/users-identity.md §3.6).
        people = await self._people(session, [row.auth_user_id for row in rows], discipline=None, workspace_id=None)
        return Paginated(
            page=params.page,
            per_page=params.per_page,
            total=total or 0,
            results=[
                WorkspacePredictionRow(
                    rank=row.rank,
                    person=people[row.auth_user_id],
                    points=row.points,
                    tournaments=row.tournaments,
                    champions=row.champions,
                )
                for row in rows
            ],
        )

    async def open_team_count(self, session: AsyncSession, tournament_id: int) -> int | None:
        """How many teams may be predicted, or ``None`` while the predictions are not open."""
        state, team_ids = await self._standing(session, tournament_id)
        return len(team_ids) if state == "open" else None

    async def settled(self, session: AsyncSession, tournament_id: int) -> list[Settled]:
        """What everybody earned, once the final places are known; empty before that."""
        state, _team_ids = await self._standing(session, tournament_id)
        if state != "finished":
            return []
        ranked = _ranked(_scored_picks(models.Tournament.id == tournament_id))
        rows = await session.execute(sa.select(ranked.c.auth_user_id, ranked.c.points, ranked.c.rank))
        return [Settled(*row) for row in rows]

    async def _standing(self, session: AsyncSession, tournament_id: int) -> _Standing:
        team, node = models.Team, models.FlowNode
        team_ids = list(
            await session.scalars(
                sa.select(team.id).where(team.tournament_id == tournament_id, _predicted_team()).order_by(team.id)
            )
        )
        if len(team_ids) < 2 or await self._ranks_players(session, tournament_id):
            return _Standing("unavailable", team_ids)
        this = models.Tournament.id == tournament_id
        finished, archived, has_places, has_picks, forming = (
            await session.execute(
                sa.select(
                    models.Tournament.is_finished,
                    models.Tournament.status == TournamentStatus.ARCHIVED,
                    sa.exists(sa.select(_final_places(this).c.team_id)),
                    sa.exists().where(models.Prediction.tournament_id == tournament_id),
                    sa.exists().where(
                        node.tournament_id == tournament_id,
                        node.kind == FlowNodeKind.FORMATION,
                        node.status != FlowNodeStatus.COMPLETED,
                    ),
                ).where(this)
            )
        ).one()
        if finished:
            if archived and not has_picks:
                return _Standing("unavailable", team_ids)
            return _Standing("finished" if has_places else "closed", team_ids)
        if forming:
            return _Standing("unavailable", team_ids)
        return _Standing("closed" if await self._started(session, team_ids) else "open", team_ids)

    @staticmethod
    async def _started(session: AsyncSession, team_ids: Sequence[int]) -> bool:
        return bool(
            await session.scalar(
                sa.select(sa.exists().select_from(models.Encounter).where(_matches_of(team_ids), _match_started()))
            )
        )

    @staticmethod
    async def _ranks_players(session: AsyncSession, tournament_id: int) -> bool:
        """Whether the tournament ends in a personal table: its final places are people's, not teams'."""
        # Imported here: the flow service loads the lifecycle notifier, which loads this module.
        from src.services.flow.service import load_flow_specs  # noqa: PLC0415

        node = models.FlowNode
        # The sink ``write_participant_results`` reads: a leaderboard nothing follows, the highest id.
        board = await session.scalar(
            sa.select(node.id)
            .where(
                node.tournament_id == tournament_id,
                node.kind == FlowNodeKind.LEADERBOARD,
                ~sa.exists().where(models.FlowEdge.source_node_id == node.id),
            )
            .order_by(node.id.desc())
            .limit(1)
        )
        if board is None:
            return False
        return resolve_units(*await load_flow_specs(session, tournament_id)).get(board) == FlowUnit.PLAYERS

    @staticmethod
    async def _mine(
        session: AsyncSession, picks: sa.Subquery, viewer_id: int, state: PredictionState
    ) -> MyPrediction | None:
        rows = (
            await session.execute(
                sa.select(picks.c.place, picks.c.team_id, picks.c.points)
                .where(picks.c.auth_user_id == viewer_id)
                .order_by(picks.c.place)
            )
        ).all()
        if not rows:
            return None
        finished = state == "finished"
        points = rank = None
        if finished:
            ranked = _ranked(picks)
            points, rank = (
                await session.execute(
                    sa.select(ranked.c.points, ranked.c.rank).where(ranked.c.auth_user_id == viewer_id)
                )
            ).one()
        return MyPrediction(
            picks=[
                PredictionPick(place=place, team_id=team_id, points=earned if finished else None)
                for place, team_id, earned in rows
            ],
            points=points,
            rank=rank,
        )

    @staticmethod
    async def _people(
        session: AsyncSession,
        auth_user_ids: Sequence[int] | dict[int, object],
        *,
        discipline: str | None,
        workspace_id: int | None,
    ) -> dict[int, PersonDisplayRead]:
        """How each account is named: the player it is linked to as everywhere on the site, else its username."""
        account, player = models.AuthUser, models.User
        rows = (
            await session.execute(
                sa.select(account.id, account.username, player.id, player.name)
                .outerjoin(player, player.auth_user_id == account.id)
                .where(account.id.in_(list(auth_user_ids)))
            )
        ).all()
        displays: dict[int, PersonDisplayRead] = {}
        # A game with no identity provider has no handle to show.
        if discipline is not None and DISCIPLINES[discipline].identity_provider is not None:
            displays = await load_person_displays(
                session,
                [player_id for _id, _username, player_id, _name in rows if player_id is not None],
                discipline=discipline,
                workspace_id=workspace_id,
            )
        return {
            account_id: _without_email(
                account_id,
                displays.get(player_id)
                or PersonDisplayRead.build(canonical=name, snapshot=username if name is None else None),
            )
            for account_id, username, player_id, name in rows
        }


prediction_service = PredictionService()
