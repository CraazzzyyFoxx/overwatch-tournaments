"""Rounds of an ``individual_swiss`` stage: start (freeze the pool, round 1) and the next round once one is closed.

Every round reshuffles the stage's players into new teams: in ``balance`` mode balancer-service forms them
(``rpc.balancer.round_teams``) and the teams closest in rank total meet. A round team has no ``tournament.team``: its
seat is written with ``team_id = NULL`` and the roster, role and captain live in the ``encounter.team_member`` snapshot.
"""

from __future__ import annotations

import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import sqlalchemy as sa
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared import models
from shared.core import enums
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.domain.best_of import best_of_config, resolve_best_of
from shared.domain.encounter_naming import build_encounter_name
from shared.domain.roster import PlayerRoster
from shared.messaging.rpc import request_rpc
from shared.repository import BracketEncounterRepository, CatalogRoleRepository, EncounterRepository, StageRepository
from shared.repository.player_standing import PlayerStandingRepository
from shared.services.encounter.participants import MemberSnapshot, place_team
from shared.services.flow_queries import stage_node_status
from shared.services.roster import roster_engine
from shared.services.team_format import tournament_slot_shape
from src.core.broker import optional_broker
from src.domain.individual_swiss import (
    PoolError,
    PoolPlayer,
    StandingLine,
    check_playoff_team_count,
    pair_closest,
    round_captain,
    score_lobbies,
    split_two,
    teams_from_ids,
    teams_per_round,
)
from src.services.individual_swiss.standings import (
    DEFAULT_PLAYOFF_TEAMS,
    order_by_role,
    recalculate_individual_stage,
    stage_pins,
    stage_players,
)
from src.services.notifications.lifecycle import lifecycle_notifier
from src.services.round_schedule import planned_round_starts

__all__ = ("IndividualSwissRoundsService", "individual_swiss_rounds_service")

_encounters = EncounterRepository()
_positions = BracketEncounterRepository()
_players = PlayerStandingRepository()
_roles = CatalogRoleRepository()
_stages = StageRepository()

Team = list[PoolPlayer]


@dataclass(frozen=True, slots=True)
class DueRound:
    """What the next round's teams are made from. Equal before and after the solver ran: the teams still fit."""

    number: int
    pool: list[PoolPlayer]
    shape: dict[str, int]
    discipline: str
    pairing_mode: enums.StagePairingMode


def _refuse(code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"code": code, "message": message})


def _roster_name(roster: PlayerRoster) -> str:
    return (roster.display_name or roster.handle or roster.player_name or f"#{roster.registration_id}")[:255]


def _pool(rows: Sequence[models.PlayerStanding]) -> list[PoolPlayer]:
    return [
        PoolPlayer(row.workspace_member_id, row.registration_id, row.display_name, row.role, row.rank) for row in rows
    ]


_ROUND_TEAMS_SUBJECT = "rpc.balancer.round_teams"
#: Above the solver's own 30 s stop: a timeout here means balancer-service is gone, not slow.
_ROUND_TEAMS_TIMEOUT = 60.0


async def _balanced_teams(pool: Sequence[PoolPlayer], shape: Mapping[str, int], discipline: str) -> list[Team]:
    """The round's teams from balancer-service; a ``PoolError`` when it cannot answer, so the round is refused."""
    team_count = teams_per_round(pool, shape)
    broker = optional_broker()
    if broker is None:
        raise PoolError("balancer_unavailable", "Балансер недоступен: нет подключения к брокеру")
    payload = {
        "discipline": discipline,
        "shape": dict(shape),
        "players": [{"id": p.member_id, "role": p.role, "rank": p.rank} for p in pool],
    }
    try:
        reply = await request_rpc(broker, payload, _ROUND_TEAMS_SUBJECT, timeout=_ROUND_TEAMS_TIMEOUT)
    except Exception as exc:
        logger.exception("Individual Swiss: balancer-service did not answer")
        raise PoolError("balancer_unavailable", f"Балансер не ответил: {type(exc).__name__}") from exc
    if reply is None or not reply.ok:
        message = reply.message if reply is not None else "ответ не в формате RPC"
        raise PoolError("balancer_failed", f"Балансер не собрал команды: {message}")
    return teams_from_ids(reply.data["teams"], pool, shape, team_count)


class IndividualSwissRoundsService:
    async def start(self, session: AsyncSession, stage: models.Stage) -> list[models.Encounter]:
        """Freeze the pool as the stage's personal table and generate round 1.

        Refuses (409 ``{code, message}``) before writing anything when a registration does not name exactly one
        ranked role or the pool does not split into equal, evenly paired teams.
        """
        if stage.qualification_locked_at is not None:
            raise _refuse("qualification_locked", "Квалификация уже закреплена: этап нельзя запустить заново")
        tournament = await session.get_one(models.Tournament, stage.tournament_id)
        shape = (await tournament_slot_shape(session, tournament.id)).slots
        node_id = (
            await session.scalars(sa.select(models.FlowNode.id).where(models.FlowNode.stage_id == stage.id))
        ).one()
        rosters = await roster_engine.for_node_input(session, node_id, pool_only=True)

        pool: list[PoolPlayer] = []
        for roster in rosters.values():
            name = _roster_name(roster)
            if roster.workspace_member_id is None:
                raise _refuse("member_required", f"{name}: у регистрации нет участника воркспейса")
            playable = roster.playable
            if len(playable) != 1:
                raise _refuse(
                    "one_role_required",
                    f"{name}: нужна ровно одна роль с рангом, сейчас {len(playable)}",
                )
            role = playable[0].role
            pool.append(PoolPlayer(roster.workspace_member_id, roster.registration_id, name, role, playable[0].rank))
        if len({player.member_id for player in pool}) != len(pool):
            raise _refuse("member_registered_twice", "Один участник воркспейса зарегистрирован дважды")
        try:
            check_playoff_team_count(
                stage.playoff_team_count or DEFAULT_PLAYOFF_TEAMS, teams_per_round(pool, shape), shape
            )
        except PoolError as exc:
            raise _refuse(exc.code, str(exc)) from exc

        await _players.delete_for_stage(session, stage.id)
        await _players.create_many(
            session,
            [
                models.PlayerStanding(
                    tournament_id=tournament.id,
                    stage_id=stage.id,
                    registration_id=player.registration_id,
                    workspace_member_id=player.member_id,
                    display_name=player.display_name,
                    role=player.role,
                    start_rank=player.rank,
                    rank=player.rank,
                )
                for player in pool
            ],
        )
        # Positions, cut line and captains from the first minute, before any result exists.
        await recalculate_individual_stage(session, stage, tournament)
        return await self._generate_round(session, stage, tournament, 1)

    async def due_stage_ids(self, session: AsyncSession, tournament_id: int) -> list[int]:
        """The tournament's live individual Swiss stages whose latest round is closed and not the last one."""
        stages = await self._live_stages(session, models.Stage.tournament_id == tournament_id)
        return [stage.id for stage in stages if await self._next_round(session, stage) is not None]

    async def due_round(self, session: AsyncSession, stage_id: int) -> DueRound | None:
        """The stage's next round as it would be made now; ``None`` when none is due."""
        stages = await self._live_stages(session, models.Stage.id == stage_id)
        number = await self._next_round(session, stages[0]) if stages else None
        if number is None:
            return None
        tournament = await session.get_one(models.Tournament, stages[0].tournament_id)
        return DueRound(
            number=number,
            pool=_pool(await stage_players(session, stage_id)),
            shape=dict((await tournament_slot_shape(session, tournament.id)).slots),
            discipline=tournament.discipline,
            pairing_mode=stages[0].pairing_mode,
        )

    async def form_teams(self, due: DueRound) -> list[Team] | None:
        """The round's teams from the solver (up to a minute, no transaction); ``None`` when the mode needs none."""
        if due.pairing_mode != enums.StagePairingMode.BALANCE:
            return None
        try:
            return await _balanced_teams(due.pool, due.shape, due.discipline)
        except PoolError as exc:
            if exc.code == "balancer_unavailable":
                # Not about the pool: the job's next attempt may reach it.
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail={"code": exc.code, "message": str(exc)}
                ) from exc
            raise _refuse(exc.code, str(exc)) from exc

    async def generate_due_round(
        self, session: AsyncSession, stage_id: int, due: DueRound, teams: list[Team] | None
    ) -> list[models.Encounter]:
        """Write round ``due``, which the caller has just re-read under the stage lock, from ``form_teams``' answer."""
        (stage,) = await self._live_stages(session, models.Stage.id == stage_id)
        tournament = await session.get_one(models.Tournament, stage.tournament_id)
        return await self._generate_round(session, stage, tournament, due.number, teams=teams)

    @staticmethod
    async def _live_stages(session: AsyncSession, *where: sa.ColumnElement[bool]) -> Sequence[models.Stage]:
        return (
            await session.scalars(
                _stages.select()
                .where(
                    *where,
                    models.Stage.stage_type == enums.StageType.INDIVIDUAL_SWISS,
                    stage_node_status(models.Stage.id) == enums.FlowNodeStatus.LIVE,
                )
                .options(selectinload(models.Stage.items))
                .execution_options(populate_existing=True)
            )
        ).all()

    async def _next_round(self, session: AsyncSession, stage: models.Stage) -> int | None:
        latest = await self._latest_round(session, stage.id)
        if latest is None:
            return None
        number, statuses = latest
        if number >= stage.max_rounds or any(s != enums.EncounterStatus.COMPLETED for s in statuses):
            return None
        return number + 1

    @staticmethod
    async def _latest_round(session: AsyncSession, stage_id: int) -> tuple[int, list[enums.EncounterStatus]] | None:
        latest = await session.scalar(
            sa.select(sa.func.max(models.BracketEncounter.round)).where(models.BracketEncounter.stage_id == stage_id)
        )
        if latest is None:
            return None
        statuses = await session.scalars(
            sa.select(models.Encounter.status)
            .join(models.BracketEncounter, models.BracketEncounter.encounter_id == models.Encounter.id)
            .where(models.BracketEncounter.stage_id == stage_id, models.BracketEncounter.round == latest)
        )
        return latest, list(statuses.all())

    async def _generate_round(
        self,
        session: AsyncSession,
        stage: models.Stage,
        tournament: models.Tournament,
        round_number: int,
        *,
        teams: list[Team] | None = None,
    ) -> list[models.Encounter]:
        rows = await stage_players(session, stage.id)
        shape = (await tournament_slot_shape(session, tournament.id)).slots
        pool = _pool(rows)
        rng = random.Random(f"{stage.id}:{round_number}")
        try:
            if stage.pairing_mode == enums.StagePairingMode.BALANCE:
                if teams is None:
                    # Round 1 only: the solver runs inside the transaction that starts the stage, which sits idle
                    # meanwhile. Production's idle_in_transaction_session_timeout (30 s) closed the connection under
                    # a 27 s solve, so outlast our own wait.
                    await session.execute(sa.text("SET LOCAL idle_in_transaction_session_timeout = '90s'"))
                    teams = await _balanced_teams(pool, shape, tournament.discipline)
                pairs = pair_closest(teams)
            else:
                by_member = {player.member_id: player for player in pool}
                lines = [
                    StandingLine(
                        row.workspace_member_id,
                        row.role,
                        row.rank,
                        row.points,
                        row.maps_won - row.maps_lost,
                        row.buchholz,
                    )
                    for row in rows
                ]
                order = order_by_role(lines, await stage_pins(session, stage.id), shape)
                lobbies = score_lobbies({role: [by_member[m] for m in ids] for role, ids in order.items()}, shape)
                pairs = [split_two(lobby, shape, rng) for lobby in lobbies]
        except PoolError as exc:
            raise _refuse(exc.code, str(exc)) from exc

        sorted_items = sorted(stage.items or [], key=lambda item: (item.order, item.id))
        stage_item_id = sorted_items[0].id if sorted_items else None
        dimension = (
            await _roles.ontology(session, discipline=tournament.discipline, workspace_id=tournament.workspace_id)
        ).rated.code
        captains = [(round_captain(first), round_captain(second)) for first, second in pairs]
        names = [(f"Команда {a.display_name}"[:255], f"Команда {b.display_name}"[:255]) for a, b in captains]
        best_of = resolve_best_of(best_of_config(stage), round_number, is_final=False)
        starts_at = (await planned_round_starts(session, stage.id)).get(round_number)

        created = [
            models.Encounter(
                workspace_id=tournament.workspace_id,
                discipline=tournament.discipline,
                tournament_id=tournament.id,
                scoring_rule_id=stage.scoring_rule_id,
                name=build_encounter_name(seat_names),
                slot_count=2,
                best_of=best_of,
                status=enums.EncounterStatus.OPEN,
                scheduled_at=starts_at,
            )
            for seat_names in names
        ]
        await _encounters.create_many(session, created)
        await _positions.create_many(
            session,
            [
                models.BracketEncounter(
                    encounter_id=encounter.id,
                    tournament_id=tournament.id,
                    stage_id=stage.id,
                    stage_item_id=stage_item_id,
                    round=round_number,
                )
                for encounter in created
            ],
        )
        for encounter, pair, pair_captains, pair_names in zip(created, pairs, captains, names, strict=True):
            for slot, (team, captain, name) in enumerate(zip(pair, pair_captains, pair_names, strict=True), 1):
                await place_team(
                    session,
                    encounter,
                    slot=slot,
                    team_id=None,
                    name=name,
                    seed=None,
                    members=[
                        MemberSnapshot(
                            workspace_member_id=player.member_id,
                            display_name=player.display_name,
                            rank=player.rank,
                            is_substitute=False,
                            roles=((dimension, player.role),),
                            is_captain=player is captain,
                        )
                        for player in team
                    ],
                )
        await session.flush()
        # DMs only, like a team Swiss round: a channel post per pairing is spam.
        await lifecycle_notifier.on_encounters_changed(session, created, channel=False)
        logger.info(
            "Individual Swiss: generated {} encounters for round {}",
            len(created),
            round_number,
            stage_id=stage.id,
            tournament_id=tournament.id,
        )
        return created


individual_swiss_rounds_service = IndividualSwissRoundsService()
