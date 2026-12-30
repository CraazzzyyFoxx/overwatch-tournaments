"""Title and place odds of the live tournaments: which are behind, and one run for one of them.

``tournament.recalculation_state`` moves with every result, correction, seat, stage setting and pin, so a tournament is
behind when its standings have completed a newer generation than its odds were computed from.
"""

from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from collections.abc import Collection, Sequence
from typing import Any

import numpy as np
import pandas as pd
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared import models
from shared.core.enums import FlowNodeKind, FlowNodeStatus, StageItemInputType, StageType, TournamentStatus
from shared.disciplines import DISCIPLINES
from shared.disciplines.analytics import AnalyticsExports
from shared.domain.flow.validate import FlowEdgeSpec, FlowNodeSpec
from shared.domain.stage_ranking import ELIMINATION_STAGE_TYPES, GROUP_STAGE_TYPES
from shared.domain.workspace_tier import VERIFIED_STATUSES
from shared.repository import (
    AnalyticsAlgorithmRepository,
    AnalyticsStandingsDistributionRepository,
    AnalyticsTournamentOddsRepository,
    StageRepository,
    TeamRepository,
)
from shared.services.realtime import Resource, Scope, emit
from shared.services.stage_encounters import bye_rounds_by_scope, load_pins, load_stage_encounters
from src.core.analytics_exports import supports_analytics, tournament_module
from src.domain.odds import OddsLink, OddsPlan, OddsStage, refusal, simulate, summarize
from src.services.ml.inference.runner import run_standings_for_tournament

logger = logging.getLogger(__name__)

__all__ = ("LiveOddsService", "live_odds_service")


class LiveOddsService:
    def __init__(
        self,
        *,
        odds: AnalyticsTournamentOddsRepository = AnalyticsTournamentOddsRepository(),
        algorithms: AnalyticsAlgorithmRepository = AnalyticsAlgorithmRepository(),
        forecasts: AnalyticsStandingsDistributionRepository = AnalyticsStandingsDistributionRepository(),
        stages: StageRepository = StageRepository(),
        teams: TeamRepository = TeamRepository(),
    ) -> None:
        self.odds = odds
        self.algorithms = algorithms
        self.forecasts = forecasts
        self.stages = stages
        self.teams = teams

    async def stale(self, session: AsyncSession) -> Sequence[Any]:
        """``(tournament_id, workspace_id, generation)`` of the live tournaments whose odds are behind.

        Hidden ones too: their organizers may look.
        """
        tournament, state, stored = (
            models.Tournament,
            models.TournamentRecalculationState,
            models.AnalyticsTournamentOdds,
        )
        rows = await session.execute(
            sa.select(
                tournament.id.label("tournament_id"),
                tournament.workspace_id,
                state.completed_generation.label("generation"),
            )
            .join(state, state.tournament_id == tournament.id)
            .join(models.Workspace, models.Workspace.id == tournament.workspace_id)
            .outerjoin(stored, stored.tournament_id == tournament.id)
            .where(
                tournament.status == TournamentStatus.LIVE,
                tournament.discipline.in_([code for code in DISCIPLINES if supports_analytics(code)]),
                models.Workspace.verification_status.in_(VERIFIED_STATUSES),
                state.completed_generation > sa.func.coalesce(stored.generation, 0),
            )
            .order_by(stored.computed_at.asc().nulls_first(), tournament.id)
        )
        return rows.all()

    async def refresh(self, session: AsyncSession, tournament_id: int, workspace_id: int, generation: int) -> str:
        """Compute and store the odds of ``generation``; commits. Returns the stored status.

        ``generation`` was read before anything here is: a result that lands meanwhile moves it on, and the next tick
        runs again.
        """
        owned = await tournament_module(session, tournament_id)
        if owned is None:
            raise LookupError(f"tournament {tournament_id} has no analytics module")
        _, exports = owned
        plan = await self.load_plan(session, tournament_id)
        series = await exports.load_series(session, [tournament_id])
        refused = refusal(plan)
        if refused == "unsupported":
            return await self.store(session, tournament_id, generation, refused)
        # Also for one that waits: the strengths are frozen by the first finished series, not by the first odds.
        await run_standings_for_tournament(session, tournament_id, workspace_id=workspace_id)
        if refused is not None:
            return await self.store(session, tournament_id, generation, refused)
        strengths = await self._strengths(session, tournament_id, exports)
        if not strengths:
            logger.warning("Tournament %d has no stored team strengths; no odds", tournament_id)
            return await self.store(session, tournament_id, generation, "failed")
        # Seconds of CPU: no read transaction idles across them (pgBouncer), and the worker's loop stays free.
        await session.commit()
        rows = await asyncio.to_thread(_play_out, plan, series, strengths, exports, seed=tournament_id)
        start = None if plan.started else {str(row["team_id"]): row["title"] for row in rows}
        return await self.store(session, tournament_id, generation, "ready", teams=rows, start=start)

    async def store(
        self,
        session: AsyncSession,
        tournament_id: int,
        generation: int,
        status: str,
        *,
        teams: Sequence[dict[str, Any]] = (),
        start: dict[str, float] | None = None,
    ) -> str:
        """Write the row, tell the open pages and commit; a newer generation that is already there stays."""
        written = await self.odds.upsert(
            session,
            {
                "tournament_id": tournament_id,
                "generation": generation,
                "status": status,
                "teams": list(teams),
                "start": start,
            },
        )
        if written:
            await emit(session, scope=Scope.tournament(tournament_id), invalidates=[Resource.TOURNAMENT_ODDS])
        await session.commit()
        return status

    async def _strengths(
        self, session: AsyncSession, tournament_id: int, exports: AnalyticsExports
    ) -> dict[int, tuple[float, float]]:
        """``team -> (strength, sd)`` from before the tournament, as its frozen forecast holds them."""
        algorithm_id = await self.algorithms.get_id_by_name(session, exports.MODELS["standings"].algorithm_name)
        if algorithm_id is None:
            return {}
        rows = await self.forecasts.list_by_tournament(session, tournament_id, algorithm_id=algorithm_id)
        return {
            row.team_id: (row.strength, row.strength_sd)
            for row in rows
            if row.strength is not None and row.strength_sd is not None
        }

    async def load_plan(self, session: AsyncSession, tournament_id: int) -> OddsPlan:
        """The tournament as it stands, for the simulator."""
        stages = await self.stages.list_by_tournament(
            session, tournament_id, options=[selectinload(models.Stage.items).selectinload(models.StageItem.inputs)]
        )
        encounter, position = models.Encounter, models.BracketEncounter
        shapes: defaultdict[int, dict[int, tuple[int, bool]]] = defaultdict(dict)
        for stage_id, encounter_id, best_of, slots, preset in await session.execute(
            sa.select(
                position.stage_id, encounter.id, encounter.best_of, encounter.slot_count, encounter.scoring_preset
            )
            .join(position, position.encounter_id == encounter.id)
            .where(position.stage_id.in_([stage.id for stage in stages]))
        ):
            shapes[stage_id][encounter_id] = best_of, slots == 2 and preset == "wins"
        link = models.EncounterLink
        links = [
            OddsLink(*row)
            for row in await session.execute(
                sa.select(
                    link.source_encounter_id, link.source_position, link.target_encounter_id, link.target_slot
                ).where(link.tournament_id == tournament_id)
            )
        ]
        byes = await bye_rounds_by_scope(session, [s.id for s in stages if s.stage_type == StageType.SWISS])
        pins = await load_pins(session, tournament_id)
        planned = []
        for stage in stages:
            shape = shapes[stage.id]
            played = stage.stage_type in GROUP_STAGE_TYPES | ELIMINATION_STAGE_TYPES
            planned.append(
                OddsStage(
                    stage,
                    status=stage.status,
                    encounters=await load_stage_encounters(session, stage.id) if played else (),
                    best_of={encounter_id: best_of for encounter_id, (best_of, _) in shape.items()},
                    links=[one for one in links if one.target_id in shape],
                    byes={item_id: rows for (stage_id, item_id), rows in byes.items() if stage_id == stage.id},
                    pins={item_id: rows for (stage_id, item_id), rows in pins.items() if stage_id == stage.id},
                    duels=not played
                    or (stage.scoring_rule.preset == "wins" and all(is_duel for _, is_duel in shape.values())),
                )
            )
        nodes, edges, formations = await self._load_flow(session, tournament_id, stages)
        team_ids = {seat.team_id for one in planned for e in one.encounters for seat in e.seats}
        team_ids |= {team_id for one in planned for team_id in _seated(one.stage)}
        team_ids |= {
            team_id
            for node_id in _feeding_formations(nodes, edges, {one.stage.id for one in planned if not _has_teams(one)})
            for team_id in formations.get(node_id, ())
        }
        teams = sorted(await self.teams.bulk_get(session, sorted(team_ids)), key=lambda team: team.id)
        return OddsPlan(teams, planned, nodes, edges, formations)

    async def _load_flow(
        self, session: AsyncSession, tournament_id: int, stages: Sequence[models.Stage]
    ) -> tuple[list[FlowNodeSpec], list[FlowEdgeSpec], dict[int, list[int]]]:
        """The flow graph, and the teams of its completed formations in their output order."""
        node, edge, result = models.FlowNode, models.FlowEdge, models.FlowNodeResult
        types = {stage.id: stage.stage_type for stage in stages}
        rows = (
            await session.scalars(sa.select(node).where(node.tournament_id == tournament_id).order_by(node.id))
        ).all()
        nodes = [
            FlowNodeSpec(row.id, FlowNodeKind(row.kind), row.config, row.stage_id, types.get(row.stage_id or 0))
            for row in rows
        ]
        edges = [
            FlowEdgeSpec(*row)
            for row in await session.execute(
                sa.select(edge.id, edge.source_node_id, edge.source_port, edge.target_node_id, edge.target_port)
                .where(edge.tournament_id == tournament_id)
                .order_by(edge.id)
            )
        ]
        formed = [r.id for r in rows if r.kind == FlowNodeKind.FORMATION and r.status == FlowNodeStatus.COMPLETED]
        formations: dict[int, list[int]] = {node_id: [] for node_id in formed}
        for node_id, team_id in await session.execute(
            sa.select(result.node_id, result.team_id)
            .where(result.node_id.in_(formed), result.team_id.is_not(None))
            .order_by(result.node_id, result.rank)
        ):
            formations[node_id].append(team_id)
        return nodes, edges, formations


def _seated(stage: models.Stage) -> list[int]:
    return [
        seat.team_id
        for item in stage.items
        for seat in item.inputs
        if seat.team_id is not None and seat.input_type != StageItemInputType.EMPTY
    ]


def _has_teams(one: OddsStage) -> bool:
    return bool(_seated(one.stage)) or any(encounter.seats for encounter in one.encounters)


def _feeding_formations(
    nodes: Sequence[FlowNodeSpec], edges: Sequence[FlowEdgeSpec], stage_ids: Collection[int]
) -> set[int]:
    """The formations whose teams go to one of these stages, straight or through filters, merges and splits."""
    by_id = {node.id: node for node in nodes}
    found: set[int] = set()
    seen = {node.id for node in nodes if node.stage_id in stage_ids}
    queue = list(seen)
    while queue:
        target = queue.pop()
        for edge in edges:
            if edge.target_node_id != target or edge.source_node_id in seen:
                continue
            seen.add(edge.source_node_id)
            kind = by_id[edge.source_node_id].kind
            if kind == FlowNodeKind.FORMATION:
                found.add(edge.source_node_id)
            elif kind != FlowNodeKind.STAGE:
                queue.append(edge.source_node_id)
    return found


def _play_out(
    plan: OddsPlan,
    series: pd.DataFrame,
    strengths: dict[int, tuple[float, float]],
    exports: AnalyticsExports,
    *,
    seed: int,
) -> list[dict[str, Any]]:
    """The odds of every team: the strengths from before the tournament, corrected by its series, then played out."""
    team_ids = [team.id for team in plan.teams]
    index = {team_id: i for i, team_id in enumerate(team_ids)}
    # A team that joined after the strengths were frozen counts as the field's mean, like any missing value.
    mean = np.array([strengths[team_id][0] if team_id in strengths else 0.0 for team_id in team_ids])
    spread = next(iter(strengths.values()))[1]
    known = series[series["home_team_id"].isin(index) & series["away_team_id"].isin(index)]
    won = known["home_maps"].to_numpy(float)
    after, covariance = exports.posterior(
        mean,
        spread,
        known["home_team_id"].map(index).to_numpy(int),
        known["away_team_id"].map(index).to_numpy(int),
        won,
        won + known["away_maps"].to_numpy(float),
    )
    return summarize(simulate(plan, after, covariance, seed=seed), team_ids)


live_odds_service = LiveOddsService()
