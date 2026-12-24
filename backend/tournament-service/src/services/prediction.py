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

__all__ = ("PredictionService", "Settled", "predicted_team", "prediction_service")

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


def predicted_team() -> sa.ColumnElement[bool]:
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
    # Deleting the only started match does reopen them: the organizer undid the start.
    encounter, room, audit = models.Encounter, models.PickBanSession, models.EncounterResultAudit
    return sa.or_(
        encounter.started_at.is_not(None),
        encounter.status == EncounterStatus.COMPLETED,
        sa.exists().where(room.encounter_id == encounter.id, room.started_at.is_not(None)).correlate(encounter),
        sa.exists().where(audit.encounter_id == encounter.id).correlate(encounter),
        all_seats_ready(),
    )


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
        .where(scope, models.Tournament.is_finished.is_(True), result.placement.is_not(None), predicted_team())
        .group_by(result.tournament_id, result.final_team_id)
        .subquery("final_places")
    )


def _picks(scope: sa.ColumnElement[bool], *, scored: bool) -> sa.CTE:
    """Every live pick of the tournaments of ``scope``: the one definition of what a pick earns. ``scored=False``
    leaves ``points`` NULL and reads no results."""
    pick = models.Prediction
    query = (
        sa.select(pick.tournament_id, pick.auth_user_id, pick.place, pick.team_id)
        .join(models.Tournament, models.Tournament.id == pick.tournament_id)
        .join(models.Team, models.Team.id == pick.team_id)
        .where(scope, predicted_team())
    )
    if not scored:
        return query.add_columns(sa.cast(sa.null(), sa.Integer).label("points")).cte("picks")
    final = _final_places(scope)
    points = sa.case(
        (final.c.place == pick.place, sa.case(_EXACT_POINTS, value=pick.place)),
        (final.c.place <= len(_EXACT_POINTS), _MISPLACED_POINTS),
        else_=0,
    )
    return (
        query.add_columns(
            points.label("points"),
            sa.and_(pick.place == 1, sa.func.coalesce(final.c.place == 1, sa.false())).label("champion"),
        )
        .outerjoin(final, final.c.team_id == pick.team_id)
        .cte("picks")
    )


def _ranked(picks: sa.CTE) -> sa.Subquery:
    """One row per person over scored ``picks``, equal points sharing a rank."""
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
    shown = f"{person.name}{person.tag or ''}"
    if _EMAIL.search(shown) or _EMAIL.search(person.canonical or ""):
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
        picks = _picks(models.Tournament.id == tournament_id, scored=state == "finished")
        # The empty grouping set is everybody: its count is the number of people, sent whoever asks.
        count = sa.func.count(picks.c.auth_user_id.distinct()).label("count")
        rows = (
            await session.execute(
                sa.select(picks.c.place, picks.c.team_id, count)
                .group_by(sa.func.grouping_sets(sa.tuple_(picks.c.place, picks.c.team_id), sa.tuple_()))
                .order_by(picks.c.place.asc().nulls_first(), count.desc(), picks.c.team_id)
            )
        ).all()
        mine = None
        if viewer_id is not None:
            mine = await self._mine(session, picks, viewer_id, finished=state == "finished")
        shares = [PredictionShare(place=place, team_id=team_id, count=n) for place, team_id, n in rows[1:]]
        return TournamentPredictions(
            state=state,
            places=standing.places,
            team_ids=team_ids,
            total=rows[0].count,
            mine=mine,
            shares=shares if state != "open" or mine is not None else None,
        )

    async def save(self, session: AsyncSession, tournament_id: int, auth_user_id: int, team_ids: Sequence[int]) -> None:
        """Replace the account's prediction while the predictions are open. Commits.

        No match, formation or tournament row is locked: a save must never hold up a result or a readiness write, and
        one that lands in the instant a match starts knows no more than one made just before it.
        """
        await self.repo.lock(session, tournament_id=tournament_id, auth_user_id=auth_user_id)
        standing = await self._standing(session, tournament_id)
        if standing.state != "open":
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
        picks = _picks(models.Tournament.id == tournament_id, scored=finished)
        if finished:
            ranked = _ranked(picks)
            query = sa.select(ranked.c.auth_user_id, ranked.c.rank, ranked.c.points)
        else:
            query = sa.select(picks.c.auth_user_id, sa.null(), sa.null()).distinct()
        totals = {user_id: (rank, points) for user_id, rank, points in await session.execute(query)}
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
            key=lambda user_id: (totals[user_id][0] or 0, people[user_id].name.casefold(), user_id),
        )
        page = order[(params.page - 1) * params.per_page :][: params.per_page]
        chosen: defaultdict[int, list[PredictionPick]] = defaultdict(list)
        for user_id, place, team_id, points in await session.execute(
            sa.select(picks.c.auth_user_id, picks.c.place, picks.c.team_id, picks.c.points)
            .where(picks.c.auth_user_id.in_(page))
            .order_by(picks.c.place)
        ):
            chosen[user_id].append(PredictionPick(place=place, team_id=team_id, points=points))
        return Paginated(
            page=params.page,
            per_page=params.per_page,
            total=len(totals),
            results=[
                TournamentPredictionRow(
                    rank=totals[user_id][0],
                    person=people[user_id],
                    points=totals[user_id][1],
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
        picks = _picks(
            sa.and_(scope, models.Tournament.id.in_(sa.select(_final_places(scope).c.tournament_id))), scored=True
        )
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
        ranked = _ranked(_picks(models.Tournament.id == tournament_id, scored=True))
        rows = await session.execute(sa.select(ranked.c.auth_user_id, ranked.c.points, ranked.c.rank))
        return [Settled(*row) for row in rows]

    async def _standing(self, session: AsyncSession, tournament_id: int) -> _Standing:
        tournament, team, node = models.Tournament, models.Team, models.FlowNode
        this = tournament.id == tournament_id
        teams = sa.select(team.id).where(team.tournament_id == tournament_id, predicted_team())
        seat = models.EncounterTeam
        started = (
            sa.exists()
            .select_from(models.Encounter)
            .where(
                models.Encounter.id.in_(sa.select(seat.encounter_id).where(seat.team_id.in_(teams))), _match_started()
            )
        )
        fact = (
            await session.execute(
                sa.select(
                    tournament.is_finished,
                    (tournament.status == TournamentStatus.ARCHIVED).label("archived"),
                    sa.func.array(teams.order_by(team.id).scalar_subquery()).label("team_ids"),
                    sa.exists().where(models.ScrimRoom.tournament_id == tournament_id).label("scrims"),
                    sa.exists()
                    .where(
                        node.tournament_id == tournament_id,
                        node.kind == FlowNodeKind.FORMATION,
                        node.status != FlowNodeStatus.COMPLETED,
                    )
                    .label("forming"),
                    # The sink ``write_participant_results`` reads: a leaderboard nothing follows, the highest id.
                    sa.select(sa.func.max(node.id))
                    .where(
                        node.tournament_id == tournament_id,
                        node.kind == FlowNodeKind.LEADERBOARD,
                        ~sa.exists().where(models.FlowEdge.source_node_id == node.id),
                    )
                    .scalar_subquery()
                    .label("board"),
                    sa.exists().where(models.Prediction.tournament_id == tournament_id).label("predicted"),
                    sa.exists(sa.select(_final_places(this).c.team_id)).label("placed"),
                    sa.case((tournament.is_finished, sa.false()), else_=started).label("started"),
                ).where(this)
            )
        ).one()
        if (
            len(fact.team_ids) < 2
            or fact.scrims
            or (fact.forming and not fact.is_finished)
            or (fact.archived and not fact.predicted)
            or (fact.board is not None and await self._ranks_players(session, tournament_id, fact.board))
        ):
            return _Standing("unavailable", fact.team_ids)
        if fact.is_finished:
            return _Standing("finished" if fact.placed else "closed", fact.team_ids)
        return _Standing("closed" if fact.started else "open", fact.team_ids)

    @staticmethod
    async def _ranks_players(session: AsyncSession, tournament_id: int, board: int) -> bool:
        """Whether the final table ``board`` is a personal one: its places are people's, not teams'."""
        # Imported here: the flow service loads the lifecycle notifier, which loads this module.
        from src.services.flow.service import load_flow_specs  # noqa: PLC0415

        return resolve_units(*await load_flow_specs(session, tournament_id)).get(board) == FlowUnit.PLAYERS

    @staticmethod
    async def _mine(session: AsyncSession, picks: sa.CTE, viewer_id: int, *, finished: bool) -> MyPrediction | None:
        query = (
            sa.select(picks.c.place, picks.c.team_id, picks.c.points)
            .where(picks.c.auth_user_id == viewer_id)
            .order_by(picks.c.place)
        )
        if finished:
            ranked = _ranked(picks)
            query = query.add_columns(ranked.c.points.label("total"), ranked.c.rank).join(
                ranked, ranked.c.auth_user_id == picks.c.auth_user_id
            )
        rows = (await session.execute(query)).all()
        if not rows:
            return None
        return MyPrediction(
            picks=[PredictionPick(place=row.place, team_id=row.team_id, points=row.points) for row in rows],
            points=rows[0].total if finished else None,
            rank=rows[0].rank if finished else None,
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
