"""A community's broadcast: the public state its OBS scenes render, the caster's controls and the OBS heartbeat.

Every write is one transaction under the workspace's ``cast_state`` row lock: the columns, ``revision``, the on-air
log, the teams' notification and the staged ``cast.updated``. The event carries the whole public state, so a client
that keeps the highest ``revision`` never has to refetch.

What OBS shows is a report, not a fact worth a row: it lives in Redis for :data:`OBS_TTL_SECONDS`. Only the moment it
went live is written, to the on-air log.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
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
from shared.services.ontology import workspace_discipline
from shared.services.person_display import load_person_displays
from shared.services.realtime import DomainEvent, Scope, emit
from src.domain.cast import changed_columns, public_picks
from src.domain.cast_live import RosterPlayer, lobby_tag
from src.schemas.cast import (
    CastCasterRead,
    CastCasterWrite,
    CastControlRead,
    CastCrewRead,
    CastInviteRead,
    CastLobbyPlayerRead,
    CastObsRead,
    CastObsReport,
    CastStateRead,
    CastUpdate,
)

__all__ = (
    "OBS_TTL_SECONDS",
    "REPORT_LIMIT",
    "REPORT_WINDOW_SECONDS",
    "CastService",
    "broadcast_key",
    "cast_service",
    "obs_key",
    "refuse",
    "take_report",
)

#: How far ahead the clock of a break may be set.
_LONGEST_PAUSE = timedelta(days=1)
#: How many people the panel offers as casters.
_CREW_LIMIT = 50
#: How long OBS counts as connected after its last report.
OBS_TTL_SECONDS = 60
#: Reports of one kind taken per workspace and window. The OBS endpoint is anonymous, and two reports sent in turns
#: would otherwise reach every subscriber each time.
REPORT_LIMIT = 30
REPORT_WINDOW_SECONDS = 10


def obs_key(workspace_id: int) -> str:
    return f"cast:obs:{workspace_id}"


def broadcast_key(workspace_id: int) -> str:
    """Since when OBS has been live."""
    return f"cast:broadcast:{workspace_id}"


async def take_report(redis: Redis, prefix: str, at: datetime) -> bool:
    """Count one report; ``False`` once the window of ``prefix`` is full."""
    key = f"{prefix}:{int(at.timestamp()) // REPORT_WINDOW_SECONDS}"
    async with redis.pipeline(transaction=True) as pipe:
        pipe.incr(key)
        pipe.expire(key, REPORT_WINDOW_SECONDS)
        count, _ = await pipe.execute()
    return count <= REPORT_LIMIT


async def _broadcast_since(redis: Redis, workspace_id: int, report: CastObsReport, now: datetime) -> datetime | None:
    """Keep the time OBS went live for as long as its pages say it is."""
    # shortcut: the report is anonymous, so anybody can spoil the times of a recording outside Twitch, the only ones
    # that start from it. Upgrade (a secret in the scene links) when it happens.
    key = broadcast_key(workspace_id)
    if not report.streaming:
        await redis.delete(key)
        return None
    async with redis.pipeline(transaction=True) as pipe:
        pipe.set(key, now.isoformat(), nx=True)
        pipe.expire(key, OBS_TTL_SECONDS)
        pipe.get(key)
        *_, since = await pipe.execute()
    return datetime.fromisoformat(since)


def refuse(status_code: int, code: str, msg: str, field: str) -> ApiHTTPException:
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
        await self.require_workspace(session, workspace_id)
        state = await self._casts.get_for_workspace(session, workspace_id)
        return state or CastState(
            workspace_id=workspace_id,
            revision=0,
            scene_command=0,
            swapped=False,
            marks={},
            casters=[],
            caster_hosts=False,
            replay_command=0,
        )

    async def control(self, session: AsyncSession, redis: Redis, workspace_id: int) -> CastControlRead:
        report = await redis.get(obs_key(workspace_id))
        state = await self._load(session, workspace_id)
        shown = await self._read(session, state)
        control = CastControlRead(
            state=shown,
            obs=None if report is None else CastObsRead.model_validate_json(report),
            invite_tag=state.invite_tag,
            aired=[]
            if shown.tournament_id is None
            else await self._casts.aired(session, workspace_id, shown.tournament_id),
            players=await self._lobby_players(session, shown),
            crew=(await self._crew(session, workspace_id))[:_CREW_LIMIT],
        )
        if state.revision == 0:
            # OBS reports count only for a community with a row: opening the panel is enough to have one, or a caster
            # who sets OBS up first would read that it is not connected.
            await self._casts.lock_or_create(session, workspace_id)
            await session.commit()
        return control

    async def _crew(self, session: AsyncSession, workspace_id: int) -> list[CastCrewRead]:
        """Everybody who may run the broadcast, by name, as the site shows them: an account goes by its player."""
        accounts = await self._casts.crew(
            session,
            await self._recipients.workspace_staff_auth_user_ids(session, workspace_id, "cast", "control"),
        )
        shown = await load_person_displays(
            session,
            [account.player_id for account in accounts if account.player_id is not None],
            discipline=await workspace_discipline(session, workspace_id=workspace_id, requested=None),
            workspace_id=workspace_id,
        )
        crew = [
            CastCrewRead(
                user_id=account.auth_user_id,
                name=account.username if account.player_id is None else shown[account.player_id].name,
                avatar_url=account.avatar_url,
            )
            for account in accounts
        ]
        return sorted(crew, key=lambda member: (member.name.casefold(), member.user_id))

    async def _named_casters(
        self, session: AsyncSession, state: CastState, casters: list[CastCasterWrite]
    ) -> list[dict[str, Any]]:
        """The casters as the scenes will show them, so a read asks nobody who they are."""
        crew: dict[int | None, CastCasterRead] = {}
        if any(caster.user_id is not None for caster in casters):
            crew = {member.user_id: member for member in await self._crew(session, state.workspace_id)}
        # The panel knows an account by its picture: one that has changed it since comes back as a mere name.
        pictures = {caster["name"]: caster["avatar_url"] for caster in state.casters}
        # A guest who has the name of somebody beside him does not get his face.
        for caster in casters:
            if caster.user_id in crew:
                pictures.pop(crew[caster.user_id].name, None)
        named = []
        for index, caster in enumerate(casters):
            if caster.user_id is not None and caster.user_id not in crew:
                raise refuse(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "cast_caster_unknown",
                    "The caster must be allowed to run this community's broadcast",
                    f"casters.{index}.user_id",
                )
            member = crew.get(caster.user_id)
            named.append(
                {
                    "name": caster.name if member is None else member.name,
                    "avatar_url": pictures.get(caster.name) if member is None else member.avatar_url,
                }
            )
        return named

    async def _lobby_players(self, session: AsyncSession, shown: CastStateRead) -> list[CastLobbyPlayerRead]:
        """Whom a caster who makes the lobby himself invites."""
        picked = shown.encounter_id or shown.next_encounter_id
        match = await self._casts.encounter(session, picked) if shown.caster_hosts and picked else None
        if match is None:
            return []
        roster = await self.roster(session, shown.workspace_id, match)
        return [
            CastLobbyPlayerRead(team_id=player.team_id, name=player.name, battletag=lobby_tag(player.accounts))
            for seat in match.seats
            for player in roster
            if player.team_id == seat.team_id and not player.replaced
        ]

    async def roster(self, session: AsyncSession, workspace_id: int, match: CastEncounterRow) -> list[RosterPlayer]:
        """Everybody on the two teams' rosters, as the site shows them."""
        players = await self._casts.players(session, [seat.team_id for seat in match.seats if seat.team_id is not None])
        shown = await load_person_displays(
            session,
            {player.user_id for player in players},
            discipline=match.discipline,
            workspace_id=workspace_id,
            snapshots={player.user_id: player.name for player in players},
        )
        return [
            RosterPlayer(
                player.team_id,
                player.user_id,
                shown[player.user_id].name,
                player.name,
                player.accounts,
                player.replaced,
            )
            for player in players
        ]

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
        self, session: AsyncSession, redis: Redis, user: AuthUser, workspace_id: int, update: CastUpdate
    ) -> CastStateRead:
        await self.require_workspace(session, workspace_id)
        change = update.model_dump(exclude_unset=True)
        state = await self._casts.lock_or_create(session, workspace_id)
        if "seen_encounter_id" in change and not await self._saw(session, state, change["seen_encounter_id"]):
            raise refuse(
                status.HTTP_409_CONFLICT, "cast_match_changed", "Another match is on air now", "seen_encounter_id"
            )
        # After the lock: a press that waited must not close a log row before the row it waited for began.
        now = datetime.now(UTC)
        if (pause_until := update.pause_until) and not now < pause_until <= now + _LONGEST_PAUSE:
            raise refuse(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "cast_pause_until",
                "The clock must run out within a day from now",
                "pause_until",
            )
        columns = changed_columns(state, change, now=now)
        if "casters" in change:
            columns["casters"] = await self._named_casters(session, state, update.casters or [])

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
            raise refuse(
                status.HTTP_409_CONFLICT, "cast_match_changed", "The match is no longer picked", "lobby.encounter_id"
            )
        if picked and state.invite_tag is None and "invite_tag" not in change:
            columns["invite_tag"] = await self._casts.battletag(session, user.id)
        for field in ("mark", "moment"):
            if (press := change.get(field)) and press["encounter_id"] != on_air:
                raise refuse(
                    status.HTTP_409_CONFLICT,
                    "cast_match_changed",
                    "Another match is on air now",
                    f"{field}.encounter_id",
                )
        for field, code, message in (
            ("mark", "cast_mark_team", "The winner must be one of the two teams on air"),
            ("banner", "cast_banner_team", "The plate must be about one of the two teams on air"),
        ):
            if (team_id := (change.get(field) or {}).get("team_id")) is None:
                continue
            match = None if on_air is None else await self._casts.encounter(session, on_air)
            if match is None or team_id not in [seat.team_id for seat in match.seats]:
                raise refuse(status.HTTP_422_UNPROCESSABLE_ENTITY, code, message, f"{field}.team_id")

        if on_air != state.encounter_id:
            await self._casts.close_match(session, workspace_id, at=now)
            if on_air is not None:
                since = await redis.get(broadcast_key(workspace_id))
                await self._casts.open_match(
                    session,
                    workspace_id,
                    tournament_id=tournament_id,
                    encounter_id=on_air,
                    at=now,
                    broadcast_started_at=None if since is None else datetime.fromisoformat(since),
                )
        if change.get("moment"):
            await self._casts.add_moment(session, workspace_id, encounter_id=on_air, at=now)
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
        read = await self.announce(session, state)
        await session.commit()
        return read

    async def _saw(self, session: AsyncSession, state: CastState, encounter_id: int | None) -> bool:
        """Whether the caster saw the match that is on air; the panel shows none of a hidden tournament."""
        if encounter_id is not None or state.encounter_id is None:
            return encounter_id == state.encounter_id
        tournament = None if state.tournament_id is None else await self._casts.tournament(session, state.tournament_id)
        return tournament is None or not tournament.public

    async def touch(self, session: AsyncSession, workspace_id: int) -> None:
        """Tell the open scenes to look again after a change outside the panel (a style). Never commits."""
        if not await self._casts.workspace_is_active(session, workspace_id):
            return
        state = await self._casts.lock(session, workspace_id)
        if state is None:
            return
        await self._casts.update_fields(session, state, {"revision": state.revision + 1})
        await self.announce(session, state)

    async def report_obs(self, session: AsyncSession, redis: Redis, workspace_id: int, report: CastObsReport) -> None:
        """Store what a scene page sees in its OBS; announce it only when something but the clock changed."""
        if not await self._casts.is_running(session, workspace_id):
            return
        seen = CastObsRead(**report.model_dump(), seen_at=datetime.now(UTC))
        if not await take_report(redis, obs_key(workspace_id), seen.seen_at):
            return  # not stored either, so the page's next heartbeat is still news
        if since := await _broadcast_since(redis, workspace_id, report, seen.seen_at):
            # With every heartbeat: a match may have gone on air while the first one was on its way.
            await self._casts.start_broadcast(session, workspace_id, at=since)
            await session.commit()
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
        # The staged event is published from ``after_commit``.
        await session.commit()

    async def require_workspace(self, session: AsyncSession, workspace_id: int) -> None:
        if not await self._casts.workspace_is_active(session, workspace_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    @staticmethod
    def _require_public(tournament: CastTournamentRow, field: str) -> None:
        if not tournament.public:
            raise refuse(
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
            raise refuse(status.HTTP_409_CONFLICT, "cast_no_tournament", "Choose a tournament first", field)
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
            raise refuse(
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
        now = datetime.now(UTC)
        picks = public_picks(state, tournament_public=tournament is not None and tournament.public, now=now)
        style = await self._styles.effective(session, picks["tournament_id"])
        return CastStateRead(
            workspace_id=state.workspace_id,
            revision=state.revision,
            scene=state.scene,
            scene_command=state.scene_command,
            scene_at=state.scene_at,
            pause_until=state.pause_until,
            caster_hosts=state.caster_hosts,
            casters=state.casters,
            replay_command=state.replay_command,
            theme=None if style is None else style.theme,
            style_id=None if style is None else style.id,
            style_revision=None if style is None else style.revision,
            server_time=now,
            **picks,
        )

    async def announce(self, session: AsyncSession, state: CastState) -> CastStateRead:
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
