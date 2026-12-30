"""The one writer of lifecycle node statuses (spec §5, §8.3, §9).

Registration, formation and stage nodes move only through ``FlowNodeService.transition``; the tournament status is
re-derived from the nodes in the same transaction.
"""

from collections.abc import Awaitable, Callable

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.enums import EncounterStatus, FlowNodeKind, FlowNodeStatus, StageType, TournamentStatus
from shared.core.errors import ApiExc, ApiHTTPException
from shared.core.flow_state import (
    FINAL_STATUSES,
    FlowNodeState,
    derive_tournament_status,
    tournament_status_after,
    validate_transition,
)
from shared.core.tournament_state import is_finished_for_status
from shared.services.flow_queries import downstream_lifecycle_started, input_boundary_tied
from shared.services.participant_result import write_participant_results
from shared.services.realtime import Resource
from src.services.admin.stage import stage_service
from src.services.flow.engine import flow_engine
from src.services.notifications.lifecycle import lifecycle_notifier
from src.services.tournament.events import (
    enqueue_achievement_evaluation,
    enqueue_flow_node_state_changed,
    enqueue_tournament_recalculation,
    enqueue_tournament_state_changed,
    publish_tournament_invalidation,
)

__all__ = ("FlowNodeService", "flow_node_service")

_S = FlowNodeStatus
#: Moving into these stamps ``completed_at``; moving out clears it.
_COMPLETE = frozenset({_S.CLOSED, _S.COMPLETED})
#: Reopening one of these changes an input that downstream nodes froze (spec §8.3).
_REOPENS = frozenset(
    {(FlowNodeKind.REGISTRATION, _S.CLOSED, _S.OPEN), (FlowNodeKind.FORMATION, _S.COMPLETED, _S.FORMING)}
)


async def _stage_of(session: AsyncSession, node: models.FlowNode) -> models.Stage:
    """The node's stage, re-read: a hook edits it and its items, and must not see a stale copy."""
    return await stage_service.get_stage(session, node.stage_id, populate_existing=True)


async def _seat_inputs(session: AsyncSession, node: models.FlowNode) -> None:
    await stage_service.seat_inputs(session, await _stage_of(session, node))


async def _start_stage(session: AsyncSession, node: models.FlowNode) -> None:
    await stage_service.start_stage(session, await _stage_of(session, node))


async def _revert_to_draft(session: AsyncSession, node: models.FlowNode) -> None:
    await stage_service.revert_to_draft(session, await _stage_of(session, node))


async def _require_teams(session: AsyncSession, node: models.FlowNode) -> None:
    if not await flow_engine.formation_rows(session, node):
        raise _conflict("formation_has_no_teams", "A formation without teams cannot be completed")


async def _require_form(session: AsyncSession, node: models.FlowNode) -> None:
    """The status is what the public page announces and the register button reads: opening an intake without a
    registration form advertises a sign-up that cannot be completed."""
    has_form = await session.scalar(
        sa.select(sa.exists().where(models.RegistrationForm.tournament_id == node.tournament_id))
    )
    if not has_form:
        raise _conflict(
            "registration_form_missing",
            "This tournament has no registration form yet. Save one before opening registration.",
        )


async def _require_swiss_lock(session: AsyncSession, node: models.FlowNode) -> None:
    """An individual Swiss stage completes by its qualification lock (Decision 7): the lock checks the rounds and
    the draft format and freezes the qualifiers, so a bare ``live → completed`` would skip all of it."""
    stage = await _stage_of(session, node)
    if stage.stage_type == StageType.INDIVIDUAL_SWISS and stage.qualification_locked_at is None:
        raise _conflict("qualification_not_locked", "An individual Swiss stage completes by locking its qualification")


#: Side effects of one move, run before the status is written.
_HOOKS: dict[
    tuple[FlowNodeKind, FlowNodeStatus, FlowNodeStatus], Callable[[AsyncSession, models.FlowNode], Awaitable[None]]
] = {
    (FlowNodeKind.REGISTRATION, _S.DRAFT, _S.OPEN): _require_form,
    (FlowNodeKind.FORMATION, _S.FORMING, _S.COMPLETED): _require_teams,
    (FlowNodeKind.STAGE, _S.DRAFT, _S.READY): _seat_inputs,
    (FlowNodeKind.STAGE, _S.READY, _S.LIVE): _start_stage,
    (FlowNodeKind.STAGE, _S.READY, _S.DRAFT): _revert_to_draft,
    (FlowNodeKind.STAGE, _S.LIVE, _S.COMPLETED): _require_swiss_lock,
}
#: Moves a competitor is waiting to hear about; announced once the status is written (the window checks read it).
_ANNOUNCED = frozenset(
    {
        (FlowNodeKind.REGISTRATION, _S.DRAFT, _S.OPEN),
        (FlowNodeKind.REGISTRATION, _S.CLOSED, _S.OPEN),
        (FlowNodeKind.REGISTRATION, _S.OPEN, _S.CHECK_IN),
    }
)


def _conflict(code: str, msg: str) -> ApiHTTPException:
    return ApiHTTPException(status_code=409, detail=[ApiExc(code=code, msg=msg)])


class FlowNodeService:
    async def transition(
        self,
        session: AsyncSession,
        node_id: int,
        target: FlowNodeStatus,
        *,
        automated: bool = False,
        recalculate: bool = True,
        actor: models.AuthUser | None,
    ) -> models.FlowNode:
        """Move a node to ``target``; locks the node row, flushes, never commits.

        ``recalculate=False`` only for the standings job itself: it completes its generation after the move.
        """
        # Lock order is tournament, then node: the guards below read other nodes, so two moves of one tournament
        # must not interleave. The unlocked read only finds the tournament; the node is re-read under the locks.
        tournament_id = await session.scalar(
            sa.select(models.FlowNode.tournament_id).where(models.FlowNode.id == node_id)
        )
        if tournament_id is None:
            raise ApiHTTPException(
                status_code=404, detail=[ApiExc(code="flow_node_not_found", msg="Flow node not found")]
            )
        tournament = await self.lock_tournament(session, tournament_id)
        node = await session.scalar(
            sa.select(models.FlowNode)
            .where(models.FlowNode.id == node_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
        if node is None:
            raise ApiHTTPException(
                status_code=404, detail=[ApiExc(code="flow_node_not_found", msg="Flow node not found")]
            )
        kind, current = FlowNodeKind(node.kind), FlowNodeStatus(node.status)
        validate_transition(kind, current, target)
        if current == _S.DRAFT and kind != FlowNodeKind.REGISTRATION:
            await self._assert_inputs_final(session, node)
        if (kind, current, target) in _REOPENS:
            await self._assert_downstream_not_started(session, node)
        if hook := _HOOKS.get((kind, current, target)):
            await hook(session, node)

        # The database clock, as ``Encounter.updated_at`` uses: the reopen rule compares the two across hosts.
        now = await session.scalar(sa.select(sa.func.clock_timestamp()))
        node.status = target.value
        if current == _S.DRAFT and node.started_at is None:
            node.started_at = now
        if target in _COMPLETE:
            node.completed_at, node.reopened_at = now, None
        elif current in _COMPLETE:
            node.completed_at = None
            if kind == FlowNodeKind.STAGE and not automated:
                node.reopened_at = now
        if (kind, current, target) in _ANNOUNCED:
            await lifecycle_notifier.on_node_entered(session, tournament, node)
        workspace_id = await session.scalar(
            sa.select(models.Tournament.workspace_id).where(models.Tournament.id == node.tournament_id)
        )
        await enqueue_flow_node_state_changed(session, node, workspace_id=workspace_id, old_status=current.value)
        await flow_engine.recompute(session, node.tournament_id)
        await self.sync_tournament_status(session, node.tournament_id)
        if kind == FlowNodeKind.FORMATION and target == _S.COMPLETED:
            await lifecycle_notifier.on_formation_completed(session, tournament, node)
        if kind == FlowNodeKind.STAGE and target in (_S.READY, _S.COMPLETED):
            await lifecycle_notifier.on_playoff_known(session, tournament)
        # A last stage that finished the tournament is already covered by the finish's own run.
        if kind == FlowNodeKind.STAGE and target == _S.COMPLETED and not tournament.is_finished:
            await enqueue_achievement_evaluation(session, tournament, [], reason="stage_completed")
        # Which stages still play and who is seated is part of what the title odds simulate. Last: every result write
        # takes the row this locks.
        if recalculate:
            await enqueue_tournament_recalculation(session, node.tournament_id)
        await publish_tournament_invalidation(
            session, node.tournament_id, (Resource.TOURNAMENT_FLOW, Resource.TOURNAMENT_STRUCTURE)
        )
        return node

    async def lock_tournament(self, session: AsyncSession, tournament_id: int) -> models.Tournament:
        """The tournament row ``FOR NO KEY UPDATE``: serializes node moves and the status write of one tournament."""
        tournament = await session.scalar(
            sa.select(models.Tournament)
            .where(models.Tournament.id == tournament_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
        if tournament is None:
            raise ApiHTTPException(
                status_code=404, detail=[ApiExc(code="tournament_not_found", msg="Tournament not found")]
            )
        return tournament

    async def sync_tournament_status(self, session: AsyncSession, tournament_id: int) -> TournamentStatus:
        """Write the status the nodes derive (spec §9); emits the state event and the finish effects on a change."""
        tournament = await self.lock_tournament(session, tournament_id)
        has_outgoing = sa.exists().where(models.FlowEdge.source_node_id == models.FlowNode.id)
        rows = await session.execute(
            sa.select(models.FlowNode.kind, models.FlowNode.status, ~has_outgoing).where(
                models.FlowNode.tournament_id == tournament_id
            )
        )
        derived = derive_tournament_status(
            [FlowNodeState(FlowNodeKind(kind), FlowNodeStatus(status), is_sink) for kind, status, is_sink in rows]
        )
        old = tournament.status
        new = tournament_status_after(old, derived)
        if new == old:
            return new
        was_finished = tournament.is_finished
        tournament.status = new
        tournament.is_finished = is_finished_for_status(new)
        if tournament.is_finished != was_finished:
            await write_participant_results(session, tournament_id)
            await lifecycle_notifier.on_results_written(session, tournament)
            # A reopen (True -> False) is a plain data change: it must not read as a finish.
            await enqueue_achievement_evaluation(
                session,
                tournament,
                ["tournament.participant_result"],
                reason="tournament_finished" if tournament.is_finished else "data_changed",
            )
        await enqueue_tournament_state_changed(session, tournament, old_status=old.value, new_status=new.value)
        await session.flush()
        return new

    async def sync_stage_completion(
        self, session: AsyncSession, tournament_id: int, completed_stage_ids: frozenset[int]
    ) -> list[int]:
        """Move stage nodes along the standings (§5.3); returns the moved node ids.

        ``live`` and in ``completed_stage_ids`` → ``completed``, but one a person took back only once one of its encounters
        changed after that: they are about to extend or correct it. ``completed`` → ``live`` only when an encounter of the
        stage is not completed AND changed after the node completed: a correction reopened it. A manual completion
        over older unfinished matches therefore stays. Individual Swiss completes by its qualification lock, never here.
        The worker holds the tournament lock, so the order is tournament → node; each node is re-read before its move.
        """
        encounter = (
            sa.exists()
            .where(
                models.BracketEncounter.stage_id == models.FlowNode.stage_id,
                models.Encounter.id == models.BracketEncounter.encounter_id,
            )
            .correlate(models.FlowNode)
        )
        reopened = encounter.where(
            models.Encounter.status != EncounterStatus.COMPLETED,
            models.Encounter.updated_at > models.FlowNode.completed_at,
        )
        held = sa.and_(
            models.FlowNode.reopened_at.is_not(None),
            ~encounter.where(models.Encounter.updated_at > models.FlowNode.reopened_at),
        )
        rows = await session.execute(
            sa.select(models.FlowNode.id, models.FlowNode.status, models.FlowNode.stage_id, reopened, held)
            .join(models.Stage, models.Stage.id == models.FlowNode.stage_id)
            .where(
                models.FlowNode.tournament_id == tournament_id,
                models.FlowNode.kind == FlowNodeKind.STAGE,
                models.Stage.stage_type != StageType.INDIVIDUAL_SWISS,
            )
            .order_by(models.FlowNode.id)
        )
        moved: list[int] = []
        for node_id, node_status, stage_id, was_reopened, is_held in rows.all():
            if node_status == _S.LIVE and stage_id in completed_stage_ids and not is_held:
                target = _S.COMPLETED
            elif node_status == _S.COMPLETED and was_reopened and stage_id not in completed_stage_ids:
                target = _S.LIVE
            else:
                continue
            current = await session.scalar(
                sa.select(models.FlowNode.status)
                .where(models.FlowNode.id == node_id)
                .execution_options(populate_existing=True)
            )
            if current == target.value:
                continue
            await self.transition(session, node_id, target, automated=True, recalculate=False, actor=None)
            moved.append(node_id)
        return moved

    async def _assert_inputs_final(self, session: AsyncSession, node: models.FlowNode) -> None:
        """Every node wired into ``node`` has its final output (a lifecycle input freezes at its first move, §8.3)."""
        not_final = await session.scalar(
            sa.select(
                sa.exists()
                .where(models.FlowEdge.target_node_id == node.id, models.FlowNode.id == models.FlowEdge.source_node_id)
                .where(models.FlowNode.status.not_in([s.value for s in FINAL_STATUSES]))
            )
        )
        if not_final:
            if await input_boundary_tied(session, node.id):
                raise _conflict("boundary_tie", "A tie at the qualification cut is unresolved; pin the table that ties")
            raise _conflict("input_not_final", "An input of this node is not final yet")

    async def _assert_downstream_not_started(self, session: AsyncSession, node: models.FlowNode) -> None:
        if await downstream_lifecycle_started(session, node.id):
            raise _conflict("downstream_started", "A node downstream of this one has already started")


flow_node_service = FlowNodeService()
