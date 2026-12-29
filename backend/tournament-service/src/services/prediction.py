"""Podium predictions: who may be predicted, until when, and what a prediction earned.

Nothing derived is stored. Whether the predictions are open follows from the formations and the matches, the points
from ``tournament.participant_result``, both on every read: a corrected result moves the table by itself.

A pick counts only while its team is one of the predicted ones, so a second formation empties the predictions made on
the first one's teams.

There are two predictions, apart from each other: the first is open until the first match, the second between the group
and the playoff, for half the points at most.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Collection, Sequence
from typing import Any, NamedTuple

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import http_status as status
from shared.core.enums import EncounterStatus, FlowNodeKind, FlowNodeStatus, FlowUnit, StageType, TournamentStatus
from shared.core.errors import ApiExc, ApiHTTPException
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.flow_state import FINAL_STATUSES, PURE_KINDS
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
    SecondPredictions,
    SecondPredictionState,
    TournamentPredictionRow,
    TournamentPredictions,
    WorkspacePredictionRow,
)
from src.services.admin.stage_common import BRACKET_STAGE_TYPES, GROUPED_GENERATION_STAGE_TYPES

__all__ = ("PredictionService", "Settled", "predicted_team", "prediction_service")

_EXACT_POINTS = {1: 5, 2: 3, 3: 2}
_MISPLACED_POINTS = 1
#: The second prediction, made knowing who is in the playoff, pays for the exact place alone.
_SECOND_EXACT_POINTS = {1: 2, 2: 1, 3: 1}
_EMAIL = re.compile(r"[^\s@]@[^\s@]+\.[^\s@]")


class Settled(NamedTuple):
    auth_user_id: int
    points: int
    rank: int


class _Standing(NamedTuple):
    """The first prediction's, and what the second one's is read from."""

    state: PredictionState
    team_ids: list[int]
    is_finished: bool
    #: The formation the teams come from.
    formation: int | None
    #: Whether anybody made a second prediction.
    has_second: bool


class _SecondStanding(NamedTuple):
    state: SecondPredictionState
    #: The teams of the playoff.
    team_ids: list[int]


def _places(team_ids: Collection[int]) -> int:
    return min(len(_EXACT_POINTS), len(team_ids))


def _last_formation(tournament_id: sa.SQLColumnExpression[int] | int) -> sa.ScalarSelect[int]:
    node = models.FlowNode
    return (
        sa.select(node.id)
        .where(
            node.tournament_id == tournament_id,
            node.kind == FlowNodeKind.FORMATION,
            node.status == FlowNodeStatus.COMPLETED,
        )
        .order_by(node.completed_at.desc().nulls_last(), node.id.desc())
        .limit(1)
        .correlate(models.Team)
        .scalar_subquery()
    )


def predicted_team() -> sa.ColumnElement[bool]:
    """``Team`` is one of its tournament's predicted teams: the output of the formation completed last. Without
    formations every team is tournament-wide, which the same output includes."""
    return formation_teams(_last_formation(models.Team.tournament_id))


def _playoff_team(*playoffs: sa.ColumnElement[bool]) -> sa.ColumnElement[bool]:
    """``Team`` is in an elimination stage of its tournament (``playoffs`` narrows which): a second prediction names
    only these. A stage still in draft takes its teams from the results wired to it, any other has them seated."""
    team, playoff, stage = models.Team, models.FlowNode, models.Stage
    edge, result, seat, item = models.FlowEdge, models.FlowNodeResult, models.StageItemInput, models.StageItem
    sent = (
        sa.exists()
        .where(
            edge.target_node_id == playoff.id,
            result.node_id == edge.source_node_id,
            result.port == edge.source_port,
            result.team_id == team.id,
        )
        .correlate(playoff, team)
    )
    seated = (
        sa.exists()
        .where(item.stage_id == playoff.stage_id, seat.stage_item_id == item.id, seat.team_id == team.id)
        .correlate(playoff, team)
    )
    return (
        sa.exists()
        .where(
            playoff.tournament_id == team.tournament_id,
            stage.id == playoff.stage_id,
            stage.stage_type.in_(BRACKET_STAGE_TYPES),
            sa.case((playoff.status == FlowNodeStatus.DRAFT, sent), else_=seated),
            *playoffs,
        )
        .correlate(team)
    )


class _Node(NamedTuple):
    id: int
    kind: str
    status: str
    stage_id: int | None
    stage_type: StageType | None
    order: int | None
    #: The nodes wired into it.
    sources: list[int]


class _Playoff(NamedTuple):
    stages: list[_Node]
    #: Whether what the stages take their teams from has its final word: no result to come, no tie at the cut.
    is_known: bool
    #: Set only when nothing is wired to the playoff: the group stages it follows,
    groups: list[_Node]
    #: and the elimination stages after it.
    later: list[_Node]


def _first_playoff(nodes: Sequence[_Node], formation: int | None) -> _Playoff | None:
    """The playoff that follows the group of ``formation``'s teams.

    It is the elimination stages wired to a Swiss or a round robin, straight or through filters and the like; one that
    only follows another of them is a later playoff. One fed by the group and by another of them (a play-in) leaves
    none: that playoff starts before all its teams are known. An organizer may also seat the playoff by hand and wire
    nothing to it: then it is the first such elimination stage after the group in the order of the stages.
    """
    by_id = {node.id: node for node in nodes}

    def above(node_id: int, *, past_stages: bool) -> set[int]:
        found: set[int] = set()
        queue = [node_id]
        while queue:
            new = [source for source in by_id[queue.pop()].sources if source not in found]
            found.update(new)
            queue += [source for source in new if past_stages or by_id[source].kind in PURE_KINDS]
        return found

    before = {node.id: above(node.id, past_stages=True) for node in nodes if node.stage_id is not None}

    def is_ours(node_id: int) -> bool:
        formations = {source for source in before[node_id] if by_id[source].kind == FlowNodeKind.FORMATION}
        return not formations or formation in formations

    stages = sorted((by_id[node_id] for node_id in before if is_ours(node_id)), key=lambda x: (x.order, x.stage_id))
    groups = {node.id for node in stages if node.stage_type in GROUPED_GENERATION_STAGE_TYPES}
    brackets = [node for node in stages if node.stage_type in BRACKET_STAGE_TYPES]
    fed = {node.id: above(node.id, past_stages=False) for node in brackets}
    wired = [node for node in brackets if fed[node.id] & groups]
    if wired:
        ids = {node.id for node in wired}
        if any(fed[node.id] & ids for node in wired):
            return None
        first = [node for node in wired if not before[node.id] & ids]
        sources = {source for node in first for source in node.sources}
        return _Playoff(first, all(by_id[source].status in FINAL_STATUSES for source in sources), [], [])
    for index, node in enumerate(stages):
        followed = [one for one in stages[:index] if one.id in groups]
        if followed and node in brackets and not node.sources:
            return _Playoff(
                [node],
                node.status != FlowNodeStatus.DRAFT and all(one.status == FlowNodeStatus.COMPLETED for one in followed),
                followed,
                [one for one in stages[index + 1 :] if one in brackets and not one.sources],
            )
    return None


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
        sa.select(pick.tournament_id, pick.auth_user_id, pick.round, pick.place, pick.team_id)
        .join(models.Tournament, models.Tournament.id == pick.tournament_id)
        .join(models.Team, models.Team.id == pick.team_id)
        .where(scope, predicted_team(), sa.or_(pick.round == 1, _playoff_team()))
    )
    if not scored:
        return query.add_columns(sa.cast(sa.null(), sa.Integer).label("points")).cte("picks")
    final = _final_places(scope)
    first = pick.round == 1
    points = sa.case(
        (sa.and_(first, final.c.place == pick.place), sa.case(_EXACT_POINTS, value=pick.place)),
        (sa.and_(first, final.c.place <= len(_EXACT_POINTS)), _MISPLACED_POINTS),
        (final.c.place == pick.place, sa.case(_SECOND_EXACT_POINTS, value=pick.place)),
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
            sa.func.count().over().label("people"),
            sa.func.count(picks.c.tournament_id.distinct()).label("tournaments"),
            # Once per tournament, though both predictions may name the champion.
            sa.func.count(picks.c.tournament_id.distinct()).filter(picks.c.champion).label("champions"),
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
        first = await self._standing(session, tournament_id)
        if first.state == "unavailable":
            return TournamentPredictions(
                state=first.state, places=0, team_ids=[], total=0, mine=None, shares=[], second=None
            )
        second = await self._second_standing(session, tournament_id, first)
        finished = first.state == "finished"
        picks = _picks(models.Tournament.id == tournament_id, scored=finished)
        # The grouping set of the round alone is everybody: its count is the number of people, sent whoever asks.
        count = sa.func.count(picks.c.auth_user_id.distinct()).label("count")
        totals: dict[int, int] = {}
        shares: defaultdict[int, list[PredictionShare]] = defaultdict(list)
        for number, place, team_id, people in await session.execute(
            sa.select(picks.c.round, picks.c.place, picks.c.team_id, count)
            .group_by(picks.c.round, sa.func.grouping_sets(sa.tuple_(picks.c.place, picks.c.team_id), sa.tuple_()))
            .order_by(picks.c.round, picks.c.place.asc().nulls_first(), count.desc(), picks.c.team_id)
        ):
            if place is None:
                totals[number] = people
            else:
                shares[number].append(PredictionShare(place=place, team_id=team_id, count=people))
        mine = {} if viewer_id is None else await self._mine(session, picks, viewer_id, finished=finished)

        def summary(number: int, team_ids: list[int], *, hidden: bool) -> dict[str, Any]:
            return {
                "places": _places(team_ids),
                "team_ids": team_ids,
                "total": totals.get(number, 0),
                "mine": mine.get(number),
                "shares": None if hidden and number not in mine else shares[number],
            }

        return TournamentPredictions(
            state=first.state,
            **summary(1, first.team_ids, hidden=first.state == "open"),
            second=second
            and SecondPredictions(
                state=second.state, **summary(2, second.team_ids, hidden=second.state in ("expected", "open"))
            ),
        )

    async def save(
        self,
        session: AsyncSession,
        tournament_id: int,
        auth_user_id: int,
        team_ids: Sequence[int],
        round_number: int = 1,
    ) -> None:
        """Replace the account's prediction of ``round_number`` while it is open. Commits.

        No match, formation or tournament row is locked: a save must never hold up a result or a readiness write, and
        one that lands in the instant a match starts knows no more than one made just before it.
        """
        await self.repo.lock(session, tournament_id=tournament_id, auth_user_id=auth_user_id)
        first = await self._standing(session, tournament_id)
        standing = first if round_number == 1 else await self._second_standing(session, tournament_id, first)
        if standing is None or standing.state != "open":
            raise _conflict()
        places = _places(standing.team_ids)
        if (
            len(team_ids) != places
            or len(set(team_ids)) != len(team_ids)
            or not set(team_ids) <= set(standing.team_ids)
        ):
            raise ApiHTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=[
                    ApiExc(
                        code="invalid_prediction",
                        msg=f"Pick {places} different teams of this {'tournament' if round_number == 1 else 'playoff'}",
                        field="team_ids",
                    )
                ],
            )
        await self.repo.replace(
            session,
            tournament_id=tournament_id,
            auth_user_id=auth_user_id,
            round_number=round_number,
            team_ids=team_ids,
        )
        await session.commit()

    async def leaderboard(
        self, session: AsyncSession, tournament_id: int, params: PredictionLeaderboardQueryParams
    ) -> Paginated[TournamentPredictionRow]:
        first = await self._standing(session, tournament_id)
        if first.state in ("unavailable", "open"):
            return Paginated(page=params.page, per_page=params.per_page, total=0, results=[])
        finished = first.state == "finished"
        second = None if finished else await self._second_standing(session, tournament_id, first)
        # Until the second prediction closes nobody sees another's, nor that they made one.
        shown = (1, 2) if finished or (second is not None and second.state == "closed") else (1,)
        picks = _picks(models.Tournament.id == tournament_id, scored=finished)
        if finished:
            ranked = _ranked(picks)
            query = sa.select(ranked.c.auth_user_id, ranked.c.rank, ranked.c.points)
        else:
            query = sa.select(picks.c.auth_user_id, sa.null(), sa.null()).where(picks.c.round.in_(shown)).distinct()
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
        chosen: defaultdict[tuple[int, int], list[PredictionPick]] = defaultdict(list)
        for user_id, number, place, team_id, points in await session.execute(
            sa.select(picks.c.auth_user_id, picks.c.round, picks.c.place, picks.c.team_id, picks.c.points)
            .where(picks.c.auth_user_id.in_(page), picks.c.round.in_(shown))
            .order_by(picks.c.place)
        ):
            chosen[user_id, number].append(PredictionPick(place=place, team_id=team_id, points=points))
        return Paginated(
            page=params.page,
            per_page=params.per_page,
            total=len(totals),
            results=[
                TournamentPredictionRow(
                    rank=totals[user_id][0],
                    person=people[user_id],
                    points=totals[user_id][1],
                    picks=chosen[user_id, 1],
                    second_picks=chosen[user_id, 2],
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

    async def open_team_count(self, session: AsyncSession, tournament_id: int, round_number: int = 1) -> int | None:
        """How many teams may be predicted, or ``None`` while the prediction of ``round_number`` is not open."""
        first = await self._standing(session, tournament_id)
        standing = first if round_number == 1 else await self._second_standing(session, tournament_id, first)
        return len(standing.team_ids) if standing is not None and standing.state == "open" else None

    async def settled(self, session: AsyncSession, tournament_id: int) -> list[Settled]:
        """What everybody earned, once the final places are known; empty before that."""
        if (await self._standing(session, tournament_id)).state != "finished":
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
                    sa.exists()
                    .where(models.Prediction.tournament_id == tournament_id, models.Prediction.round == 2)
                    .label("has_second"),
                    _last_formation(tournament_id).label("formation"),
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
            state: PredictionState = "unavailable"
        elif fact.is_finished:
            state = "finished" if fact.placed else "closed"
        else:
            state = "closed" if fact.started else "open"
        return _Standing(state, fact.team_ids, fact.is_finished, fact.formation, fact.has_second)

    async def _second_standing(
        self, session: AsyncSession, tournament_id: int, first: _Standing
    ) -> _SecondStanding | None:
        """Where the second prediction stands, or ``None``: the first one is still open, there is no playoff after a
        group, or the time for it has passed and nobody made one."""
        if first.state in ("unavailable", "open") or (first.is_finished and not first.has_second):
            return None
        node, stage, edge = models.FlowNode, models.Stage, models.FlowEdge
        rows = await session.execute(
            sa.select(
                node.id,
                node.kind,
                node.status,
                node.stage_id,
                stage.stage_type,
                stage.order,
                sa.func.array(sa.select(edge.source_node_id).where(edge.target_node_id == node.id).scalar_subquery()),
            )
            .outerjoin(stage, stage.id == node.stage_id)
            .where(node.tournament_id == tournament_id)
        )
        playoff = _first_playoff([_Node(*row) for row in rows], first.formation)
        if playoff is None:
            return None
        team, seat, item, result = models.Team, models.StageItemInput, models.StageItem, models.FlowNodeResult
        position, match = models.BracketEncounter, models.Encounter
        teams = sa.select(team.id).where(
            team.tournament_id == tournament_id,
            predicted_team(),
            _playoff_team(node.stage_id.in_([one.stage_id for one in playoff.stages])),
        )

        def seats(stages: Sequence[_Node]) -> sa.Select[tuple[int | None]]:
            return (
                sa.select(seat.team_id)
                .join(item, item.id == seat.stage_item_id)
                .where(item.stage_id.in_([one.stage_id for one in stages]))
            )

        def matches(stages: Sequence[_Node]) -> sa.Select[tuple[int]]:
            return sa.select(position.encounter_id).where(position.stage_id.in_([one.stage_id for one in stages]))

        def unseated(one: _Node) -> sa.ColumnElement[bool]:
            """A team of the stage is still to come: a seat stands empty that is no bye."""
            taken = sa.select(sa.func.count(sa.column("team_id"))).select_from(seats([one]).subquery())
            sent = (
                sa.select(sa.func.count(result.team_id))
                .join(edge, sa.and_(edge.source_node_id == result.node_id, edge.source_port == result.port))
                .where(edge.target_node_id == one.id)
                .scalar_subquery()
            )
            if one.status == FlowNodeStatus.DRAFT:
                return sent == 0
            if one.sources:
                empty = sa.exists(seats([one]).where(seat.team_id.is_(None)))
                return sa.and_(empty, taken.scalar_subquery() < sent)
            # Seated by hand, a team at a time: only the generated bracket says how many seats there are, by the slots
            # no earlier match fills.
            slots = sa.select(sa.func.sum(match.slot_count)).where(match.id.in_(matches([one])))
            links = sa.select(sa.func.count()).where(models.EncounterLink.target_encounter_id.in_(matches([one])))
            first_seats = slots.scalar_subquery() - links.scalar_subquery()
            return sa.func.coalesce(taken.scalar_subquery() < first_seats, sa.true())

        other = sa.false()
        if playoff.groups:
            played = sa.select(models.EncounterTeam.team_id).where(
                models.EncounterTeam.encounter_id.in_(matches(playoff.groups)),
                models.EncounterTeam.team_id.is_not(None),
            )
            here = seats(playoff.stages).where(seat.team_id.is_not(None))
            # A team from elsewhere: not this group's playoff. A team already waiting in a later stage: a play-in.
            other = sa.or_(
                sa.exists(here.where(seat.team_id.not_in(played))),
                sa.exists(seats(playoff.later).where(seat.team_id.not_in(here))),
            )
        fact = (
            await session.execute(
                sa.select(
                    sa.func.array(teams.order_by(team.id).scalar_subquery()).label("team_ids"),
                    sa.or_(*(unseated(one) for one in playoff.stages)).label("unseated"),
                    sa.exists()
                    .select_from(match)
                    .where(match.id.in_(matches(playoff.stages)), _match_started())
                    .label("started"),
                    other.label("other"),
                )
            )
        ).one()
        over = fact.started or any(one.status == FlowNodeStatus.COMPLETED for one in playoff.stages)
        if first.is_finished or over:
            state: SecondPredictionState = "finished" if first.state == "finished" else "closed"
            return _SecondStanding(state, fact.team_ids) if first.has_second else None
        if fact.other:
            return None
        if not playoff.is_known or fact.unseated or len(fact.team_ids) < 2:
            return _SecondStanding("expected", [])
        return _SecondStanding("open", fact.team_ids)

    @staticmethod
    async def _ranks_players(session: AsyncSession, tournament_id: int, board: int) -> bool:
        """Whether the final table ``board`` is a personal one: its places are people's, not teams'."""
        # Imported here: the flow service loads the lifecycle notifier, which loads this module.
        from src.services.flow.service import load_flow_specs  # noqa: PLC0415

        return resolve_units(*await load_flow_specs(session, tournament_id)).get(board) == FlowUnit.PLAYERS

    @staticmethod
    async def _mine(session: AsyncSession, picks: sa.CTE, viewer_id: int, *, finished: bool) -> dict[int, MyPrediction]:
        """The viewer's predictions by round."""
        query = (
            sa.select(picks.c.round, picks.c.place, picks.c.team_id, picks.c.points)
            .where(picks.c.auth_user_id == viewer_id)
            .order_by(picks.c.place)
        )
        if finished:
            ranked = _ranked(picks)
            query = query.add_columns(ranked.c.points.label("total"), ranked.c.rank, ranked.c.people).join(
                ranked, ranked.c.auth_user_id == picks.c.auth_user_id
            )
        mine: dict[int, MyPrediction] = {}
        for row in await session.execute(query):
            own = mine.setdefault(
                row.round,
                MyPrediction(picks=[], points=row.total, rank=row.rank, people=row.people)
                if finished
                else MyPrediction(picks=[], points=None, rank=None, people=None),
            )
            own.picks.append(PredictionPick(place=row.place, team_id=row.team_id, points=row.points))
        return mine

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
