"""Lifecycle facts a competitor is waiting to hear: registration opened, the
check-in started, their next match is ready to play, predictions opened (for the
tournament, then for its playoff), what a prediction earned and who won.

Called inline from the mutations that produce those facts (``FlowNodeService.transition`` into a registration node's
``open`` / ``check_in``, a completed formation, a completed group, the finish, encounter
create/update, bracket advancement), inside
the caller's transaction and before its ``commit()`` -- the same shape as every
other ``notify()`` producer in this service. Nothing here commits, and nothing
here raises for a missing recipient: a lifecycle write must not fail because
somebody has no account behind their roster row.

Every call is keyed. ``dedupe_key`` is what makes the hooks re-entrant, and
they need to be: a node can flap (``open`` -> ``closed`` -> ``open``),
the round scheduler sends one PATCH per encounter with the time
it already has, and an encounter reaches :meth:`on_encounter_changed` from
every site that can fill a team slot. The key says "this event", so a repeat
writes nothing; a *new* opponent or a *new* match time is a new key, hence a
fresh notification.

``ponytail:`` a window that opens *lazily* -- a manual transition made before
``starts_at``, a schedule row landing a start time already in the past, or
``allow_late_registration`` flipped on later -- notifies nobody, because only a
status write reaches this module. The upgrade path is a step of the reminders
tick (``reminders.py``) that detects the window crossing itself.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, NamedTuple

import sqlalchemy as sa
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums, tournament_state
from shared.core.chrono import chrono_sort_key
from shared.domain.bracket_roles import third_place_condition
from shared.domain.pick_ban_config import has_pool
from shared.domain.workspace_tier import is_verified_or_trusted
from shared.repository import TournamentRecalculationStateRepository
from shared.repository.notification_recipients import NotificationRecipientRepository
from shared.services.flow_queries import downstream_formation_pending, upstream_registration_node_ids
from shared.services.notifications import PersonalNotification, broadcast, notify_users
from src.services.bracket.advancement import AdvanceOutcome, advance_after_result
from src.services.notifications.finished import finished_post_reader
from src.services.prediction import prediction_service
from src.services.registration.windows import is_check_in_open_for, is_sign_up_open_for, node_config, windows_service
from src.services.tournament.events import registration_node_label


def _pick_ban_sessions():
    """The pick-ban service, loaded on first use.

    Module scope would make every admin encounter write depend on the whole
    pick-ban stack loading, and the notifier only reaches it on the two paths
    below. Resolved through the singleton on each call, so a test patching
    ``pick_ban_session_service`` still intercepts both.
    """
    from src.services.encounter.pick_ban_session import pick_ban_session_service  # noqa: PLC0415

    return pick_ban_session_service


__all__ = (
    "LifecycleNotifier",
    "PlayableMatch",
    "advance_and_announce",
    "after_encounter_teams_changed",
    "lifecycle_notifier",
)


#: How long after its end a tournament's finish is still news: organizers correct old tournaments months later.
_FINISH_NEWS_WINDOW = timedelta(days=14)


def _as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _phase_entry(schedule: Iterable[models.FlowNodeSchedule], phase: str) -> models.FlowNodeSchedule | None:
    return next((entry for entry in schedule if entry.phase == phase), None)


class PlayableMatch(NamedTuple):
    """One match its rosters can be told about: an ``encounter.scheduled`` snapshot and who it is for."""

    encounter_id: int
    payload: dict[str, Any]
    #: The match, its opponents and its time: any of them changed is another event.
    dedupe_key: str
    workspace_id: int
    #: Whether the community's channel may hear of it.
    broadcasts: bool
    #: Seated team -> the accounts on its roster.
    rosters: dict[int, list[int]]


class LifecycleNotifier:
    """The tournament events that people are told about."""

    def __init__(
        self,
        *,
        recipient_repo: NotificationRecipientRepository = NotificationRecipientRepository(),
        recalculation_repo: TournamentRecalculationStateRepository = TournamentRecalculationStateRepository(),
    ) -> None:
        self.recipient_repo = recipient_repo
        self.recalculation_repo = recalculation_repo

    async def on_node_entered(
        self, session: AsyncSession, tournament: models.Tournament, node: models.FlowNode
    ) -> None:
        """Announce the registration node that has just been moved into ``open`` or ``check_in``.

        Called with the new status already assigned. Any other move is silent. Every payload names the node
        ("Day 3") and carries its id, so the check-in button knows which entry to check in.
        """
        schedule = await windows_service.load_schedule(session, node.id)
        if node.status == enums.FlowNodeStatus.OPEN:
            await self._registration_opened(session, tournament, node, schedule)
        elif node.status == enums.FlowNodeStatus.CHECK_IN:
            await self._check_in_opened(session, tournament, node, schedule)

    async def _registration_opened(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        node: models.FlowNode,
        schedule: list[models.FlowNodeSchedule],
    ) -> None:
        if not is_sign_up_open_for(node, schedule):
            # The status says open but the button does not work yet (the window has not started). Inviting people
            # to a sign-up that refuses them is worse than saying nothing.
            logger.info("registration.opened skipped for node {}: sign-up window is closed", node.id)
            return

        if tournament.is_hidden:
            # A hidden tournament is admin-only: nobody hears of it, no channel either.
            return

        entry = _phase_entry(schedule, "open")
        payload = {
            "tournament_id": tournament.id,
            "tournament_name": tournament.name,
            "node_name": await registration_node_label(session, tournament.id, node.id),
            "registration_node_id": node.id,
            # ``allow_late_registration`` lifts ``ends_at``, so there is no closing time to promise.
            "closes_at": None if node_config(node).allow_late_registration else (entry.ends_at if entry else None),
        }
        await self._tell_players(session, tournament, node, payload)
        if tournament.discord_broadcasts_enabled:
            await broadcast(
                session,
                kind="registration.opened",
                payload=payload,
                workspace_id=tournament.workspace_id,
                dedupe_key=f"flow_node:{node.id}",
            )

    async def _tell_players(
        self, session: AsyncSession, tournament: models.Tournament, node: models.FlowNode, payload: dict[str, Any]
    ) -> None:
        """Invite whoever played in this community in the last year or asked to hear of tournaments, once per
        tournament; the bell tells everybody else who may care, and the invited ones of the tournament's next intakes."""
        workspace_id = tournament.workspace_id
        workspace = (
            await session.execute(
                sa.select(
                    models.Workspace.name, models.Workspace.is_hidden, models.Workspace.verification_status
                ).where(models.Workspace.id == workspace_id)
            )
        ).one()
        if workspace.is_hidden:
            return
        payload = {**payload, "workspace_id": workspace_id, "workspace_name": workspace.name}
        invite_key, opened_key = f"tournament:{tournament.id}", f"flow_node:{node.id}"
        invited = await self.recipient_repo.told(session, kind="registration.invite", dedupe_key=invite_key)
        told = await self.recipient_repo.told(session, kind="registration.opened", dedupe_key=opened_key)
        accounts = await self.recipient_repo.registration_opened_auth_user_ids(
            session,
            tournament_id=tournament.id,
            workspace_id=workspace_id,
            # Anybody can create a community and a tournament: until it is verified, only its own people hear of it.
            discipline=tournament.discipline if is_verified_or_trusted(workspace) else None,
        )
        invites: list[PersonalNotification] = []
        opened: list[PersonalNotification] = []
        for account, (played_here, asked) in accounts.items():
            invite = invited.get(account)
            # Who asked after the bell had told them of this intake is not told of it twice.
            if invite is None and (played_here or (asked and account not in told)):
                news = payload if played_here else {**payload, "asked": True}
                invites.append(PersonalNotification(account, news, invite_key, workspace_id))
            elif invite is None or invite["registration_node_id"] != node.id:
                # An intake closed and opened again is not news to whoever was invited to it.
                opened.append(PersonalNotification(account, payload, opened_key, workspace_id))
        await notify_users(session, kind="registration.invite", notifications=invites)
        await notify_users(session, kind="registration.opened", notifications=opened)

    async def _check_in_opened(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        node: models.FlowNode,
        schedule: list[models.FlowNodeSchedule],
    ) -> None:
        if not is_check_in_open_for(node, schedule):
            logger.info("check_in.opened skipped for node {}: check-in window is not active", node.id)
            return

        entry = _phase_entry(schedule, "check_in")
        payload = {
            "tournament_id": tournament.id,
            "tournament_name": tournament.name,
            "node_name": await registration_node_label(session, tournament.id, node.id),
            "registration_node_id": node.id,
            "closes_at": entry.ends_at if entry else None,
        }
        dedupe_key = f"flow_node:{node.id}"
        recipients = await self.recipient_repo.check_in_pending_auth_user_ids(session, node.id)
        await notify_users(
            session,
            kind="check_in.opened",
            notifications=[
                PersonalNotification(auth_user_id, payload, dedupe_key, tournament.workspace_id)
                for auth_user_id in recipients
            ],
        )
        if not tournament.is_hidden and tournament.discord_broadcasts_enabled:
            await broadcast(
                session,
                kind="check_in.opened",
                payload=payload,
                workspace_id=tournament.workspace_id,
                dedupe_key=dedupe_key,
            )

    async def on_formation_completed(
        self, session: AsyncSession, tournament: models.Tournament, formation: models.FlowNode
    ) -> None:
        """Tell whoever was left without a team, and post that the podium may be predicted: only once the last
        formation is done and no match has started."""
        if tournament.is_hidden:
            return
        await self._left_in_reserve(session, tournament, formation)
        await self._predictions_opened(session, tournament)

    async def on_playoff_known(self, session: AsyncSession, tournament: models.Tournament) -> None:
        """Post that the podium may be predicted a second time, if it may. Called in the transaction of whatever can
        settle who is in the playoff: the group's end, a tie decided at the cut, a changed rule, a seat, a generated
        bracket. Delivery drops a repeat."""
        if not tournament.is_finished:
            await self._predictions_opened(session, tournament, playoff=True)

    async def _predictions_opened(
        self, session: AsyncSession, tournament: models.Tournament, *, playoff: bool = False
    ) -> None:
        """Never fails the caller: a post is not worth a result or a stage's move."""
        if tournament.is_hidden or not tournament.discord_broadcasts_enabled:
            return
        tournament_id = tournament.id
        try:
            async with session.begin_nested():
                teams = await prediction_service.open_team_count(session, tournament_id, 2 if playoff else 1)
                if teams is None:
                    return
                await broadcast(
                    session,
                    kind="predictions.opened",
                    payload={
                        "tournament_id": tournament_id,
                        "tournament_name": tournament.name,
                        "teams": teams,
                        "playoff": playoff or None,
                    },
                    workspace_id=tournament.workspace_id,
                    # One post each per tournament: a playoff seated again is not news.
                    dedupe_key=f"tournament:{tournament_id}{':playoff' if playoff else ''}",
                )
        except Exception:
            logger.exception("predictions.opened post failed", tournament_id=tournament_id)

    async def _left_in_reserve(
        self, session: AsyncSession, tournament: models.Tournament, formation: models.FlowNode
    ) -> None:
        """Per registration node whose last formation this was: its players who are on no team of the tournament.

        The same rule as the site's ``noTeam`` step: not for whole teams, and not where individual rounds pick who
        reaches the formation -- there "no team" means they did not qualify.
        """
        individual_rounds = sa.exists().where(
            models.Stage.tournament_id == tournament.id,
            models.Stage.stage_type == enums.StageType.INDIVIDUAL_SWISS,
        )
        if await session.scalar(sa.select(individual_rounds)):
            return
        for node_id in await upstream_registration_node_ids(session, formation.id):
            node = await session.get_one(models.FlowNode, node_id)
            config = node_config(node)
            if config.intake == "team" or await downstream_formation_pending(session, node_id):
                continue
            window = _phase_entry(await windows_service.load_schedule(session, node_id), "check_in")
            recipients = await self.recipient_repo.reserve_auth_user_ids(
                session, node_id, checked_in_only=config.check_in or window is not None
            )
            payload = {
                "tournament_id": tournament.id,
                "tournament_name": tournament.name,
                "node_name": await registration_node_label(session, tournament.id, node_id),
                "registration_node_id": node_id,
            }
            await notify_users(
                session,
                kind="tournament.reserve",
                notifications=[
                    PersonalNotification(auth_user_id, payload, f"flow_node:{node_id}", tournament.workspace_id)
                    for auth_user_id in recipients
                ],
            )

    async def on_results_written(self, session: AsyncSession, tournament: models.Tournament) -> None:
        """Tell everybody who predicted what it earned, and the channel who won. Called after every write of the final
        places, because the places may follow the finish; the key keeps each to one."""
        if tournament.is_hidden:
            return
        settled = await prediction_service.settled(session, tournament.id)
        await notify_users(
            session,
            kind="predictions.settled",
            notifications=[
                PersonalNotification(
                    row.auth_user_id,
                    {
                        "tournament_id": tournament.id,
                        "tournament_name": tournament.name,
                        "points": row.points,
                        "rank": row.rank,
                        "total": len(settled),
                    },
                    f"tournament:{tournament.id}",
                    tournament.workspace_id,
                )
                for row in settled
            ],
        )
        await self.post_finished(session, tournament)

    async def post_finished(
        self, session: AsyncSession, tournament: models.Tournament, *, settled_generation: int = 0
    ) -> None:
        """Post who won, unless the standings are about to change: the standings job calls this again when it is done,
        with the generation it computed. Never fails the caller; delivery drops a repeat."""
        _start, ended, _id = chrono_sort_key(tournament)
        if (
            not tournament.is_finished
            or tournament.is_hidden
            or not tournament.discord_broadcasts_enabled
            or ended < datetime.now(UTC) - _FINISH_NEWS_WINDOW
        ):
            return
        tournament_id = tournament.id
        try:
            async with session.begin_nested():
                if await self.recalculation_repo.is_outstanding(
                    session, tournament_id, settled_generation=settled_generation
                ):
                    return
                payload = await finished_post_reader.payload(session, tournament)
                if payload is not None:
                    await broadcast(
                        session,
                        kind="tournament.finished",
                        payload=payload,
                        workspace_id=tournament.workspace_id,
                        dedupe_key=f"tournament:{tournament_id}",
                    )
        except Exception:
            logger.exception("tournament.finished post failed", tournament_id=tournament_id)

    async def on_encounter_changed(
        self,
        session: AsyncSession,
        encounter: models.Encounter,
        *,
        channel: bool = True,
    ) -> None:
        """Tell every seated roster they have a match ready to play, and against whom.

        A time is not what makes it news -- knowing the opponent is -- so a fully
        seated encounter notifies whether or not it is scheduled. What silences
        it is the match being unplayable or already under way: an empty seat, a
        preview bracket nobody can enter, a started or completed encounter
        (backfilled results, Challonge imports), a finished tournament.

        "Fully seated" is as many live participations as the card has slots,
        which is the same question for a duel and for a lobby.

        ``channel=False`` keeps the event personal. Bulk producers (stage
        activation, Swiss rounds, requalification, Challonge sync) fill a
        dozen encounters in one go, and a dozen channel posts is spam.
        """
        await self.on_encounters_changed(session, [encounter], channel=channel)

    async def on_encounters_changed(
        self,
        session: AsyncSession,
        encounters: Sequence[models.Encounter],
        *,
        channel: bool = False,
    ) -> None:
        """:meth:`on_encounter_changed` for every encounter of a bulk producer at once.

        Same rules per encounter, in a constant number of statements (see :meth:`playable`), and every row goes
        through one ``notify_users`` (one dedupe lookup, one insert). ``channel`` defaults to False because the
        batch callers are the bulk producers.
        """
        if any(encounter.id is None for encounter in encounters):
            # ``create_encounter`` calls this before its own flush when the
            # recalculation enqueue was skipped (scrim containers); the id is
            # part of the dedupe key, and the seats are read by it.
            await session.flush()
        matches = await self.playable(session, encounters)
        await notify_users(
            session,
            kind="encounter.scheduled",
            notifications=[
                PersonalNotification(auth_user_id, match.payload, match.dedupe_key, match.workspace_id)
                for match in matches
                for auth_user_id in dict.fromkeys(account for roster in match.rosters.values() for account in roster)
            ],
        )
        for match in matches:
            if channel and match.broadcasts:
                await broadcast(
                    session,
                    kind="encounter.scheduled",
                    payload=match.payload,
                    workspace_id=match.workspace_id,
                    dedupe_key=match.dedupe_key,
                )

    async def playable(self, session: AsyncSession, encounters: Sequence[models.Encounter]) -> list[PlayableMatch]:
        """Those of ``encounters`` both rosters can be told about (the rules are :meth:`on_encounter_changed`'s), with
        the snapshot, the key and the accounts of the message.

        A constant number of statements: seats, bracket positions, stages, tournaments, team names and rosters are
        read once for the batch, the pick-ban flag once per (stage, round). Column reads, not entity loads: a
        tournament row drags its grid and schedule along, and this only needs six of its columns.
        """
        pending = [
            encounter
            for encounter in encounters
            if encounter.started_at is None and encounter.status != enums.EncounterStatus.COMPLETED
        ]
        if not pending:
            return []

        seats: dict[int, list[tuple[int | None, str]]] = {}
        seat_rows = await session.execute(
            sa.select(models.EncounterTeam.encounter_id, models.EncounterTeam.team_id, models.EncounterTeam.name)
            .where(
                models.EncounterTeam.encounter_id.in_([encounter.id for encounter in pending]),
                models.EncounterTeam.active.is_(True),
            )
            .order_by(models.EncounterTeam.encounter_id, models.EncounterTeam.slot, models.EncounterTeam.id)
        )
        for encounter_id, team_id, name in seat_rows.all():
            seats.setdefault(encounter_id, []).append((team_id, name))
        seated = [
            encounter
            for encounter in pending
            if len(seats.get(encounter.id, ())) >= encounter.slot_count
            and all(team_id is not None for team_id, _name in seats.get(encounter.id, ()))
        ]
        if not seated:
            return []

        # Liveness as ``is_encounter_live`` decides it: no position (a scrim, a
        # mix) or no stage is live; otherwise the stage must be published.
        position_rows = await session.execute(
            sa.select(
                models.BracketEncounter.encounter_id,
                models.BracketEncounter.stage_id,
                models.BracketEncounter.round,
                third_place_condition(models.BracketEncounter.encounter_id, models.BracketEncounter.round),
            ).where(models.BracketEncounter.encounter_id.in_([encounter.id for encounter in seated]))
        )
        positions = {
            encounter_id: (stage_id, round_, third_place)
            for encounter_id, stage_id, round_, third_place in position_rows.all()
        }
        stage_ids = sorted({stage_id for stage_id, _round, _third_place in positions.values() if stage_id is not None})
        unpublished: set[int] = set()
        if stage_ids:
            stage_rows = await session.execute(
                sa.select(models.Stage.id, models.Stage.is_published).where(models.Stage.id.in_(stage_ids))
            )
            unpublished = {stage_id for stage_id, is_published in stage_rows.all() if not is_published}
        live = [
            encounter for encounter in seated if positions.get(encounter.id, (None, 0, False))[0] not in unpublished
        ]
        if not live:
            return []

        tournament_rows = await session.execute(
            sa.select(
                models.Tournament.id,
                models.Tournament.name,
                models.Tournament.status,
                models.Tournament.workspace_id,
                models.Tournament.is_hidden,
                models.Tournament.discord_broadcasts_enabled,
            ).where(models.Tournament.id.in_(sorted({encounter.tournament_id for encounter in live})))
        )
        tournaments = {row.id: row for row in tournament_rows.all()}
        live = [
            encounter
            for encounter in live
            if encounter.tournament_id in tournaments
            and not tournament_state.is_finished_for_status(tournaments[encounter.tournament_id].status)
        ]
        if not live:
            return []

        team_ids = sorted({team_id for encounter in live for team_id, _name in seats[encounter.id]})
        name_rows = await session.execute(
            sa.select(models.Team.id, models.Team.name).where(models.Team.id.in_(team_ids))
        )
        names = dict(name_rows.all())
        rosters = await self.recipient_repo.team_roster_auth_user_ids(session, team_ids)

        pick_ban: dict[tuple[int, int | None, int, bool], bool] = {}
        matches: list[PlayableMatch] = []
        for encounter in live:
            tournament = tournaments[encounter.tournament_id]
            stage_id, round_, third_place = positions.get(encounter.id, (None, 0, False))
            coordinate = (encounter.tournament_id, stage_id, round_, third_place)
            if coordinate not in pick_ban:
                pick_ban[coordinate] = await self._has_pick_ban(session, *coordinate)
            # Normalized to UTC first: the same instant arriving as a naive column
            # value and as an offset-aware payload must produce the same key, or a
            # re-save of an unchanged time would read as a reschedule.
            scheduled_at = _as_utc(encounter.scheduled_at) if encounter.scheduled_at is not None else None
            encounter_team_ids = [team_id for team_id, _name in seats[encounter.id]]
            payload = {
                "encounter_id": encounter.id,
                "tournament_id": tournament.id,
                "tournament_name": tournament.name,
                "team_names": [names.get(team_id) or name for team_id, name in seats[encounter.id]],
                "scheduled_at": scheduled_at,
                "pick_ban": pick_ban[coordinate],
            }
            # The opponent is half the event: a slot refilled with another team is
            # a new match to prepare for, not a repeat of the old one.
            dedupe_key = (
                f"encounter:{encounter.id}:{':'.join(str(team_id) for team_id in encounter_team_ids)}:"
                f"{scheduled_at.isoformat() if scheduled_at is not None else 'tbd'}"
            )
            matches.append(
                PlayableMatch(
                    encounter_id=encounter.id,
                    payload=payload,
                    dedupe_key=dedupe_key,
                    workspace_id=tournament.workspace_id,
                    broadcasts=not tournament.is_hidden and tournament.discord_broadcasts_enabled,
                    rosters={team_id: rosters.get(team_id, []) for team_id in encounter_team_ids},
                )
            )
        return matches

    async def _has_pick_ban(
        self, session: AsyncSession, tournament_id: int, stage_id: int | None, round_: int, third_place: bool
    ) -> bool:
        """Whether this bracket coordinate resolves to a pick-ban with a pool --
        the same question ``PregameRoomLink`` asks on the frontend.

        An encounter with no bracket position -- a scrim, a mix -- resolves at
        the tournament level only (``stage_id=None, round_=0``).

        Sessions are not consulted: they only exist once both captains are
        ready, which is after the message this flag is for.
        """
        for kind in (enums.PickBanKind.MAP, enums.PickBanKind.HERO):
            config = await _pick_ban_sessions().resolve_config_at_level(
                session,
                tournament_id=tournament_id,
                kind=kind,
                stage_id=stage_id,
                round=round_,
                third_place=third_place,
            )
            if config is not None and has_pool(config):
                return True
        return False


lifecycle_notifier = LifecycleNotifier()


async def after_encounter_teams_changed(
    session: AsyncSession,
    encounter: models.Encounter,
    *,
    channel: bool,
) -> None:
    """Everything a filled-in (or re-assigned) team slot owes, in one call.

    The pick-ban rooms follow the new pairing, then both rosters hear who they
    play. Lives here rather than beside the pick-ban service because the
    notifier already resolves pick-ban configs; the service is reached through
    its singleton, so a test patching ``pick_ban_session_service`` at any call
    site still intercepts the sync.
    """
    await _pick_ban_sessions().sync_all_pick_ban_sessions_after_team_change(session, encounter)
    await lifecycle_notifier.on_encounter_changed(session, encounter, channel=channel)


async def advance_and_announce(
    session: AsyncSession,
    encounter: models.Encounter,
    *,
    channel: bool = True,
) -> AdvanceOutcome:
    """Advance ``encounter``'s standing, then settle what each filled seat owes.

    Advancement is the path where an already-scheduled slot finally learns who
    plays in it, so every encounter the bracket just put a team into gets the
    same upkeep as any other seat change: its pick-ban rooms follow the new
    pairing and both rosters hear who they play. The shared primitive cannot do
    this itself -- the notifier and the pick-ban service are this service's.
    """
    outcome = await advance_after_result(session, encounter)
    for target_id in dict.fromkeys(target for target, _slot in outcome.placed):
        await after_encounter_teams_changed(
            session, await session.get_one(models.Encounter, target_id), channel=channel
        )
    return outcome
