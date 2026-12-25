"""A community's broadcast: the public state its OBS scenes render, the caster's controls and the OBS heartbeat.

Every write is one transaction under the workspace's ``cast_state`` row lock: the columns, ``revision``, the on-air
log, the teams' notification and the staged ``cast.updated``. The event carries the whole public state, so a client
that keeps the highest ``revision`` never has to refetch.

What OBS shows is a report, not a fact worth a row: it lives in Redis for :data:`OBS_TTL_SECONDS`.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core import enums
from shared.core import http_status as status
from shared.core.errors import ApiExc, ApiHTTPException
from shared.core.errors import BaseAPIException as HTTPException
from shared.models.identity.auth_user import AuthUser
from shared.models.stream.cast import CastState
from shared.repository.cast import CastEncounterRow, CastRepository, CastTournamentRow
from shared.repository.cast_style import CastStyleRepository
from shared.repository.notification_recipients import NotificationRecipientRepository
from shared.services.notifications import PersonalNotification, notify_users
from shared.services.realtime import DomainEvent, Scope, emit
from src.domain.cast import changed_columns, public_picks
from src.schemas.cast import CastControlRead, CastInviteRead, CastObsRead, CastObsReport, CastStateRead, CastUpdate

__all__ = ("OBS_REPORT_LIMIT", "OBS_REPORT_WINDOW_SECONDS", "OBS_TTL_SECONDS", "CastService", "cast_service", "obs_key")

#: How long OBS counts as connected after its last report.
OBS_TTL_SECONDS = 60
#: Reports taken per workspace and window. The endpoint is anonymous, and two reports sent in turns would otherwise
#: reach every subscriber each time.
OBS_REPORT_LIMIT = 30
OBS_REPORT_WINDOW_SECONDS = 10


def obs_key(workspace_id: int) -> str:
    return f"cast:obs:{workspace_id}"


def _refuse(status_code: int, code: str, msg: str, field: str) -> ApiHTTPException:
    return ApiHTTPException(status_code=status_code, detail=[ApiExc(code=code, msg=msg, field=field)])


class CastService:
    def __init__(
        self,
        *,
        casts: CastRepository = CastRepository(),
        styles: CastStyleRepository = CastStyleRepository(),
        recipients: NotificationRecipientRepository = NotificationRecipientRepository(),
    ) -> None:
        self._casts = casts
        self._styles = styles
        self._recipients = recipients

    async def state(self, session: AsyncSession, workspace_id: int) -> CastStateRead:
        return await self._read(session, await self._load(session, workspace_id))

    async def _load(self, session: AsyncSession, workspace_id: int) -> CastState:
        await self._require_workspace(session, workspace_id)
        state = await self._casts.get_for_workspace(session, workspace_id)
        return state or CastState(workspace_id=workspace_id, revision=0, scene_command=0, swapped=False, marks={})

    async def control(self, session: AsyncSession, redis: Redis, workspace_id: int) -> CastControlRead:
        report = await redis.get(obs_key(workspace_id))
        state = await self._load(session, workspace_id)
        control = CastControlRead(
            state=await self._read(session, state),
            obs=None if report is None else CastObsRead.model_validate_json(report),
            invite_tag=state.invite_tag,
        )
        if state.revision == 0:
            # OBS reports count only for a community with a row: opening the panel is enough to have one, or a caster
            # who sets OBS up first would read that it is not connected.
            await self._casts.lock_or_create(session, workspace_id)
            await session.commit()
        return control

    async def invite(
        self, session: AsyncSession, user: AuthUser, workspace_id: int, encounter_id: int
    ) -> CastInviteRead:
        """Whom the players of a picked match invite. Nobody else reads it: a BattleTag may be hidden on a profile."""
        state = await self._load(session, workspace_id)
        # What anyone may see, not the row: a tournament hidden after its match was picked shows none.
        shown = await self._read(session, state)
        match = await self._casts.encounter(session, encounter_id)
        if match is None or encounter_id not in (shown.encounter_id, shown.next_encounter_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="The broadcast does not show this match")
        rosters = await self._recipients.team_roster_auth_user_ids(
            session, [seat.team_id for seat in match.seats if seat.team_id is not None]
        )
        if not any(user.id in roster for roster in rosters.values()):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the players of the match may ask")
        return CastInviteRead(invite_tag=state.invite_tag)

    async def update(
        self, session: AsyncSession, user: AuthUser, workspace_id: int, update: CastUpdate
    ) -> CastStateRead:
        await self._require_workspace(session, workspace_id)
        change = update.model_dump(exclude_unset=True)
        state = await self._casts.lock_or_create(session, workspace_id)
        # After the lock: a press that waited must not close a log row before the row it waited for began.
        now = datetime.now(UTC)
        columns = changed_columns(state, change, now=now)

        tournament_id = columns.get("tournament_id", state.tournament_id)
        tournament = None if tournament_id is None else await self._casts.tournament(session, tournament_id)
        if change.get("tournament_id") is not None:
            if tournament is None or tournament.workspace_id != workspace_id:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tournament not found")
            self._require_public(tournament, "tournament_id")
        picked = {
            field: await self._pick(session, tournament_id, tournament, change[field], field)
            for field in ("next_encounter_id", "encounter_id")
            if change.get(field) is not None
        }

        on_air = columns.get("encounter_id", state.encounter_id)
        upcoming = columns.get("next_encounter_id", state.next_encounter_id)
        if (lobby := change.get("lobby")) and lobby["encounter_id"] not in (on_air, upcoming):
            raise _refuse(
                status.HTTP_409_CONFLICT, "cast_match_changed", "The match is no longer picked", "lobby.encounter_id"
            )
        if picked and state.invite_tag is None and "invite_tag" not in change:
            columns["invite_tag"] = await self._casts.battletag(session, user.id)
        if mark := change.get("mark"):
            if mark["encounter_id"] != on_air:
                raise _refuse(
                    status.HTTP_409_CONFLICT, "cast_match_changed", "Another match is on air now", "mark.encounter_id"
                )
            if mark["team_id"] is not None:
                match = await self._casts.encounter(session, on_air)
                if match is None or mark["team_id"] not in [seat.team_id for seat in match.seats]:
                    raise _refuse(
                        status.HTTP_422_UNPROCESSABLE_ENTITY,
                        "cast_mark_team",
                        "The winner must be one of the two teams on air",
                        "mark.team_id",
                    )

        if on_air != state.encounter_id:
            await self._casts.close_match(session, workspace_id, at=now)
            if on_air is not None:
                await self._casts.open_match(
                    session, workspace_id, tournament_id=tournament_id, encounter_id=on_air, at=now
                )
        await self._casts.update_fields(session, state, {**columns, "revision": state.revision + 1})
        # What the write left as next, not what was sent: a match put on air by the same request is no longer next.
        if (upcoming := columns.get("next_encounter_id")) is not None:
            await self._warn_teams(
                session,
                user,
                workspace_id=workspace_id,
                payload={
                    "encounter_id": upcoming,
                    "tournament_id": tournament_id,
                    "tournament_name": tournament.name,
                },
                encounter=picked["next_encounter_id"],
            )
        read = await self._announce(session, state)
        await session.commit()
        return read

    async def touch(self, session: AsyncSession, workspace_id: int) -> None:
        """Tell the open scenes to look again after a change outside the panel (a style). Never commits."""
        if not await self._casts.workspace_is_active(session, workspace_id):
            return
        state = await self._casts.lock(session, workspace_id)
        if state is None:
            return
        await self._casts.update_fields(session, state, {"revision": state.revision + 1})
        await self._announce(session, state)

    async def report_obs(self, session: AsyncSession, redis: Redis, workspace_id: int, report: CastObsReport) -> None:
        """Store what a scene page sees in its OBS; announce it only when something but the clock changed."""
        if not await self._casts.is_running(session, workspace_id):
            return
        seen = CastObsRead(**report.model_dump(), seen_at=datetime.now(UTC))
        if not await self._take_report(redis, workspace_id, seen.seen_at):
            return  # not stored either, so the page's next heartbeat is still news
        # SET .. GET: several scene pages of one OBS report at once, and only the first to bring news announces it.
        stored = await redis.set(obs_key(workspace_id), seen.model_dump_json(), ex=OBS_TTL_SECONDS, get=True)
        if stored is not None:
            previous = CastObsRead.model_validate_json(stored)
            if previous.model_dump(exclude={"seen_at"}) == report.model_dump():
                return
        await emit(
            session,
            scope=Scope.workspace(workspace_id),
            data=DomainEvent(domain="cast", event_type="cast.obs", payload=seen.model_dump(mode="json"), durable=False),
        )
        # Writes no row: the staged event is published from ``after_commit``.
        await session.commit()

    @staticmethod
    async def _take_report(redis: Redis, workspace_id: int, at: datetime) -> bool:
        """Count one report; ``False`` once the workspace's window is full."""
        key = f"{obs_key(workspace_id)}:{int(at.timestamp()) // OBS_REPORT_WINDOW_SECONDS}"
        async with redis.pipeline(transaction=True) as pipe:
            pipe.incr(key)
            pipe.expire(key, OBS_REPORT_WINDOW_SECONDS)
            count, _ = await pipe.execute()
        return count <= OBS_REPORT_LIMIT

    async def _require_workspace(self, session: AsyncSession, workspace_id: int) -> None:
        if not await self._casts.workspace_is_active(session, workspace_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    @staticmethod
    def _require_public(tournament: CastTournamentRow, field: str) -> None:
        if not tournament.public:
            raise _refuse(
                status.HTTP_409_CONFLICT, "cast_tournament_hidden", "A hidden tournament cannot be shown", field
            )

    async def _pick(
        self,
        session: AsyncSession,
        tournament_id: int | None,
        tournament: CastTournamentRow | None,
        encounter_id: int,
        field: str,
    ) -> CastEncounterRow:
        """The match a caster picked, once it may be shown."""
        if tournament is None:
            raise _refuse(status.HTTP_409_CONFLICT, "cast_no_tournament", "Choose a tournament first", field)
        # Hidden after it was chosen: the panel no longer shows it, and no match of it may go on air.
        self._require_public(tournament, field)
        encounter = await self._casts.encounter(session, encounter_id)
        if encounter is None or encounter.tournament_id != tournament_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Encounter not found")
        if (
            encounter.slot_count != 2
            or len(encounter.seats) != 2
            or any(seat.team_id is None for seat in encounter.seats)
        ):
            raise _refuse(
                status.HTTP_409_CONFLICT, "cast_match_not_ready", "Both teams of the match must be known", field
            )
        return encounter

    async def _warn_teams(
        self,
        session: AsyncSession,
        user: AuthUser,
        *,
        workspace_id: int,
        payload: dict[str, Any],
        encounter: CastEncounterRow,
    ) -> None:
        """Ask both rosters to wait for the caster, once per match however often it is picked."""
        if encounter.status == enums.EncounterStatus.COMPLETED:
            return  # nothing left to wait for or to start
        rosters = await self._recipients.team_roster_auth_user_ids(session, [seat.team_id for seat in encounter.seats])
        payload = {**payload, "team_names": [seat.name for seat in encounter.seats]}
        await notify_users(
            session,
            kind="encounter.on_air",
            notifications=[
                PersonalNotification(auth_user_id, payload, f"encounter:{payload['encounter_id']}:cast", workspace_id)
                for auth_user_id in dict.fromkeys(member for roster in rosters.values() for member in roster)
            ],
            actor_auth_user_id=user.id,
        )

    async def _read(self, session: AsyncSession, state: CastState) -> CastStateRead:
        tournament = None if state.tournament_id is None else await self._casts.tournament(session, state.tournament_id)
        picks = public_picks(state, tournament_public=tournament is not None and tournament.public)
        style = await self._styles.effective(session, picks["tournament_id"])
        return CastStateRead(
            workspace_id=state.workspace_id,
            revision=state.revision,
            scene=state.scene,
            scene_command=state.scene_command,
            scene_at=state.scene_at,
            pause_until=state.pause_until,
            style_id=None if style is None else style.id,
            style_revision=None if style is None else style.revision,
            server_time=datetime.now(UTC),
            **picks,
        )

    async def _announce(self, session: AsyncSession, state: CastState) -> CastStateRead:
        """Stage ``cast.updated``. The topic is public, so the event does not name the caster."""
        read = await self._read(session, state)
        await emit(
            session,
            scope=Scope.workspace(state.workspace_id),
            data=DomainEvent(
                domain="cast", event_type="cast.updated", payload=read.model_dump(mode="json"), durable=False
            ),
        )
        return read


cast_service = CastService()
