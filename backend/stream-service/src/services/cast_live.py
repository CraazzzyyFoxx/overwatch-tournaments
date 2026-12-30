"""The game's log, told by a browser on the PC that made the lobby: a win marks its map, a kill streak is a plate.

Such a report is one transaction under the ``cast_state`` row lock, like a press in the panel (``src.services.cast``).
Where the map stands is for the match page: it needs no broadcast, and goes to ``src.services.live_match``.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core import enums
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.models.identity.auth_user import AuthUser
from shared.models.stream.cast import CastMoment, CastState
from shared.rbac.workspace_lookup import captains_tournament_encounter
from shared.repository.cast import CastEncounterRow, CastRepository
from src.domain.cast import banner_on_screen
from src.domain.cast_live import (
    RosterPlayer,
    killer,
    kills_banner,
    log_position,
    reported_team,
    standing,
    streak_key,
)
from src.schemas.cast import CastLiveKills, CastLiveReport
from src.services.cast import CastService, cast_service, refuse, take_report
from src.services.live_match import LiveMatchService, live_match_service

__all__ = ("CastLiveService", "cast_live_service", "live_key")

_PLAYER_LENGTH = CastMoment.player.type.length


def live_key(workspace_id: int, encounter_id: int) -> str:
    # By match: any captain on the platform may ask, and only his own match's reports are his to use up.
    return f"cast:live:{workspace_id}:{encounter_id}"


class CastLiveService:
    def __init__(
        self,
        *,
        casts: CastRepository = CastRepository(),
        broadcast: CastService = cast_service,
        matches: LiveMatchService = live_match_service,
    ) -> None:
        self._casts = casts
        self._broadcast = broadcast
        self._matches = matches

    async def report(
        self,
        session: AsyncSession,
        redis: Redis,
        user: AuthUser,
        workspace_id: int,
        encounter_id: int,
        report: CastLiveReport,
    ) -> None:
        await self._broadcast.require_workspace(session, workspace_id)
        match = await self._casts.encounter(session, encounter_id)
        await self._require_reporter(session, user, workspace_id, encounter_id, match)
        if not await take_report(redis, live_key(workspace_id, encounter_id), datetime.now(UTC)):
            return
        if report.state is not None:
            await self._stand(session, redis, workspace_id, encounter_id, match, report)
            return
        state = await self._casts.lock(session, workspace_id)
        if match is None or state is None or state.encounter_id != encounter_id:
            raise refuse(status.HTTP_409_CONFLICT, "cast_match_changed", "The match is not on air now", "encounter_id")
        # After the lock, as in ``CastService.update``.
        now = datetime.now(UTC)
        roster = await self._broadcast.roster(session, workspace_id, match)
        team_id = reported_team(report.team, report.opponents, roster)
        if team_id is None:
            return

        columns = await self._mark(session, state, match, report, team_id)
        if columns is None:
            return
        if report.kills and (player := killer(report.kills.player, team_id, roster)):
            columns |= await self._streak(session, state, match, report.log, report.kills, player, now)
        if not columns:
            await session.commit()  # a moment may have been written while the caster's own plate stays
            return
        # Which map a log is, is nobody's news.
        announced = columns.keys() != {"live_logs"}
        if announced:
            columns["revision"] = state.revision + 1
        await self._casts.update_fields(session, state, columns)
        if announced:
            await self._broadcast.announce(session, state)
        await session.commit()

    async def _stand(
        self,
        session: AsyncSession,
        redis: Redis,
        workspace_id: int,
        encounter_id: int,
        match: CastEncounterRow | None,
        report: CastLiveReport,
    ) -> None:
        """Keep where the map stands for the match page. Nothing announces it: every reader waits for the delay."""
        tournament = (
            None
            if match is None or match.tournament_id is None
            else await self._casts.tournament(session, match.tournament_id)
        )
        # The reporter was checked in the path's community, and no broadcast vouches that the match is one of its own.
        if match is None or tournament is None or tournament.workspace_id != workspace_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Encounter not found")
        roster = await self._broadcast.roster(session, workspace_id, match)
        team_id = reported_team(report.team, report.opponents, roster)
        other_id = reported_team(report.opponents, report.team, roster)
        if team_id is None or other_id is None:
            return
        shown = standing(report, team_id, other_id, roster)
        if report.map:
            shown.map = await self._casts.catalog_name(
                session, discipline=match.discipline, kind="map", name=report.map
            )
        await self._matches.keep(redis, encounter_id, shown, datetime.now(UTC))

    async def _require_reporter(
        self,
        session: AsyncSession,
        user: AuthUser,
        workspace_id: int,
        encounter_id: int,
        match: CastEncounterRow | None,
    ) -> None:
        if any(
            user.has_workspace_permission(workspace_id, *permission)
            for permission in (("cast", "control"), ("log", "create"))
        ):
            return
        if (
            match is None
            or match.tournament_id is None
            or not await captains_tournament_encounter(
                session, user, tournament_id=match.tournament_id, encounter_id=encounter_id
            )
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Only a captain of the match or the caster may report it"
            )

    async def _mark(
        self, session: AsyncSession, state: CastState, match: CastEncounterRow, report: CastLiveReport, team_id: int
    ) -> dict[str, Any] | None:
        """Bind the log to its map at its first report, and score that map when it is won; ``None``: no map of this match."""
        games = await self._casts.games(session, state.encounter_id)
        map_ids = (
            await self._casts.catalog_ids(session, discipline=match.discipline, kind="map", name=report.map)
            if report.map and report.log not in state.live_logs
            else []
        )
        position = log_position(
            report.log,
            map_ids=map_ids,
            games=games,
            best_of=match.best_of,
            marks=state.marks,
            live_logs=state.live_logs,
        )
        if position is None:
            return None
        columns: dict[str, Any] = {}
        if report.log not in state.live_logs:
            columns["live_logs"] = {**state.live_logs, report.log: position}
        # A finished series has its official word on every map. A mark that is there stays: the caster sees the game.
        official = match.status == enums.EncounterStatus.COMPLETED or any(
            game.confirmed for game in games if game.position == position
        )
        if report.won and not official and str(position) not in state.marks:
            columns["marks"] = {**state.marks, str(position): team_id}
        return columns

    async def _streak(
        self,
        session: AsyncSession,
        state: CastState,
        match: CastEncounterRow,
        log: str,
        told: CastLiveKills,
        player: RosterPlayer,
        now: datetime,
    ) -> dict[str, Any]:
        """Keep the moment, and put the plate up unless the caster's own is on screen."""
        news = await self._casts.keep_streak(
            session,
            state.workspace_id,
            encounter_id=state.encounter_id,
            streak=streak_key(log, player, told.at),
            at=now - timedelta(seconds=told.seconds),
            player=player.name[:_PLAYER_LENGTH],
            kills=told.count,
        )
        shown = banner_on_screen(state, now)
        if not news or (shown and shown["kills"] is None):
            return {}
        heroes = (
            await self._casts.catalog_ids(session, discipline=match.discipline, kind="character", name=told.hero)
            if told.hero
            else []
        )
        return {
            "banner": kills_banner(
                state.revision + 1,
                title=player.name,
                kills=told.count,
                seconds=told.seconds,
                team_id=player.team_id,
                character_id=heroes[0] if heroes else None,
                now=now,
            )
        }


cast_live_service = CastLiveService()
