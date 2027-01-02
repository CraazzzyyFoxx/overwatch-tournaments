"""What the ``tournament.finished`` channel post says: the champion, the final they won, the MVP and the series that
turned the tournament."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from shared import models
from shared.core import enums
from shared.repository.stats_queries import match_context, player_lines, stat_value
from shared.services.person_display import load_person_displays
from src.services.encounter.service import encounter_service
from src.services.odds import odds_service

__all__ = ("FinishedPostReader", "finished_post_reader")

#: The share of the completed series, in percent, whose logs must be in before the post names an MVP.
_MVP_LOG_PERCENT = 80


class FinishedPostReader:
    async def payload(self, session: AsyncSession, tournament: models.Tournament) -> dict[str, Any] | None:
        """The post's payload; ``None`` while the final places name no single champion."""
        champion = await self._champion(session, tournament)
        if champion is None:
            return None
        name, team_id = champion
        return {
            "tournament_id": tournament.id,
            "tournament_name": tournament.name,
            "champion": name,
            **(await self._final(session, tournament.id, team_id) if team_id is not None else {}),
            **await self._mvp(session, tournament),
            **await self._turning_point(session, tournament.id),
        }

    async def _champion(self, session: AsyncSession, tournament: models.Tournament) -> tuple[str, int | None] | None:
        """``(name, team id)`` of the only first place; no team id when the final table ranks people."""
        result, unit = models.ParticipantResult, models.FlowNodeResult
        member, team = models.WorkspaceMember, models.Team
        rows = (
            await session.execute(
                sa.select(
                    member.player_id,
                    # A person's place is theirs, whatever team they last played for.
                    sa.case((member.id.is_(None), team.id)).label("team_id"),
                    sa.case((member.id.is_(None), team.name)).label("team_name"),
                )
                .select_from(result)
                .outerjoin(
                    unit,
                    sa.and_(
                        unit.node_id == result.source_node_id, unit.workspace_member_id == result.workspace_member_id
                    ),
                )
                .outerjoin(member, member.id == unit.workspace_member_id)
                .outerjoin(team, team.id == result.final_team_id)
                .where(result.tournament_id == tournament.id, result.placement == 1)
                .distinct()
                .limit(2)
            )
        ).all()
        # Two first places (parallel brackets, a table per role, a tie) leave nobody to call the champion.
        if len(rows) != 1:
            return None
        ((player_id, team_id, team_name),) = rows
        if player_id is not None:
            return await self._person_name(session, tournament, player_id), None
        return (team_name, team_id) if team_id is not None else None

    async def _final(self, session: AsyncSession, tournament_id: int, champion_id: int) -> dict[str, str]:
        """The rival and the score of the final the champion won; empty when their last stage has no final."""
        encounter, position, stage = models.Encounter, models.BracketEncounter, models.Stage
        seat, rival = models.EncounterTeam, aliased(models.EncounterTeam)
        last_stage = (
            sa.select(position.stage_id)
            .join(stage, stage.id == position.stage_id)
            .join(seat, seat.encounter_id == position.encounter_id)
            .where(position.tournament_id == tournament_id, seat.team_id == champion_id, seat.active.is_(True))
            .order_by(stage.order.desc(), stage.id.desc())
            .limit(1)
            .correlate(None)
            .scalar_subquery()
        )
        won = (
            await session.execute(
                sa.select(encounter.id, seat.score, rival.score.label("rival_score"), rival.name)
                .join(position, position.encounter_id == encounter.id)
                .join(seat, seat.encounter_id == encounter.id)
                .join(rival, sa.and_(rival.encounter_id == encounter.id, rival.id != seat.id))
                .where(
                    position.stage_id == last_stage,
                    encounter.slot_count == 2,
                    encounter.status == enums.EncounterStatus.COMPLETED,
                    seat.team_id == champion_id,
                    seat.active.is_(True),
                    rival.active.is_(True),
                    seat.score > rival.score,
                )
            )
        ).all()
        finals = await encounter_service.is_final_by_encounter(session, [row.id for row in won])
        final = next((row for row in won if finals[row.id]), None)
        if final is None:
            return {}
        return {"runner_up": final.name, "score": f"{final.score:g}:{final.rival_score:g}"}

    async def _mvp(self, session: AsyncSession, tournament: models.Tournament) -> dict[str, Any]:
        """The MVP the site shows (``mapPlayerStats`` in ``frontend/src/lib/tournament/insights-query.ts``), once
        enough logs are in; empty before that and for a game without the stat."""
        encounter = models.Encounter
        completed, logged = (
            await session.execute(
                sa.select(sa.func.count(), sa.func.count().filter(encounter.has_logs.is_(True)))
                .select_from(encounter)
                .where(
                    encounter.tournament_id == tournament.id,
                    encounter.status == enums.EncounterStatus.COMPLETED,
                    # A lobby never produces a match log.
                    encounter.slot_count == 2,
                )
            )
        ).one()
        if not logged or logged * 100 < completed * _MVP_LOG_PERCENT:
            return {}
        context, lines = match_context(discipline=tournament.discipline), player_lines(discipline=tournament.discipline)
        # Materialized, as in stats-service: the few matches of the tournament drive the read of the lines.
        matches = (
            sa.select(context.c.id)
            .where(context.c.tournament_id == tournament.id)
            .cte("tournament_matches")
            .prefix_with("MATERIALIZED")
        )
        place = stat_value(lines.c["values"], enums.LogStatsName.ImpactRank, discipline=tournament.discipline)
        average = sa.func.avg(place)
        players = (
            await session.execute(
                sa.select(
                    lines.c.player_id,
                    average.label("average"),
                    average.cast(sa.Numeric(10, 2)).label("shown"),
                    sa.func.count(lines.c.match_id.distinct()).label("maps"),
                )
                .join(matches, matches.c.id == lines.c.match_id)
                .where(lines.c.entity_id.is_(None), place.is_not(None))
                .group_by(lines.c.player_id)
            )
        ).all()
        if not players:
            return {}
        median = sorted(row.maps for row in players)[len(players) // 2]
        best = min(
            (row for row in players if row.maps >= median), key=lambda row: (row.average, -row.maps, row.player_id)
        )
        return {"mvp": await self._person_name(session, tournament, best.player_id), "mvp_place": float(best.shown)}

    async def _turning_point(self, session: AsyncSession, tournament_id: int) -> dict[str, Any]:
        """The turning point the site shows; empty without one. The odds may fail here: the post goes out all the
        same, and never waits for them."""
        team = models.Team
        try:
            async with session.begin_nested():
                turn = (await odds_service.read(session, tournament_id)).turning_point
                if turn is None:
                    return {}
                rows = await session.execute(
                    sa.select(team.id, team.name).where(team.id.in_((turn.team_id, turn.opponent_id)))
                )
                names = dict(rows.all())
                return {
                    "turning_team": names[turn.team_id],
                    "turning_opponent": names[turn.opponent_id],
                    "turning_score": f"{turn.team_score:g}:{turn.opponent_score:g}",
                    "turning_before": turn.before,
                    "turning_after": turn.after,
                }
        except Exception:
            logger.exception("the turning point of a finished tournament failed", tournament_id=tournament_id)
            return {}

    @staticmethod
    async def _person_name(session: AsyncSession, tournament: models.Tournament, user_id: int) -> str:
        """The person as this tournament's pages name them, without the ``#tag``."""
        roster, member = models.Player, models.WorkspaceMember
        snapshot = await session.scalar(
            sa.select(roster.name)
            .join(member, member.id == roster.workspace_member_id)
            .where(roster.tournament_id == tournament.id, member.player_id == user_id)
            .order_by(roster.id.desc())
            .limit(1)
        )
        displays = await load_person_displays(
            session,
            [user_id],
            discipline=tournament.discipline,
            workspace_id=tournament.workspace_id,
            snapshots={user_id: snapshot},
        )
        return displays[user_id].name


finished_post_reader = FinishedPostReader()
