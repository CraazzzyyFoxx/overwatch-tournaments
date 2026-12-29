"""Telling captains and organizers that a captain contradiction needs a decision.

Two flows produce the same stalemate — ``map_report`` when the two per-map
claims for one position disagree, ``captain`` when the two FINAL series scores
do. The captains of a disputed map are told at once (:func:`notify_captains`):
most contradictions are a typo they fix themselves within a minute or two. Only
one that outlives ``ORGANIZER_DELAY`` needs somebody with ``match.result`` to
adopt a side, and nobody sits watching the admin screens for it, so the
reminders tick pages the organizers then (:func:`page_organizers`).

Lives beside the two producers rather than in ``shared.services.notifications``
because it is a tournament-domain decision (which workspace owns the encounter,
which permission marks an organizer), not part of the inbox primitive.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from shared.core.enums import EncounterGameState, EncounterResultStatus
from shared.models.encounter.audit import EncounterResultAudit
from shared.models.encounter.encounter import Encounter
from shared.models.encounter.game import EncounterGame
from shared.models.encounter.room_event import EncounterRoomEvent
from shared.models.encounter.team import EncounterTeam, EncounterTeamMember
from shared.models.identity.user import User
from shared.models.platform.notification import Notification
from shared.models.tenancy.workspace import WorkspaceMember
from shared.models.tournament.team import Team
from shared.models.tournament.tournament import Tournament
from shared.repository.notification_recipients import NotificationRecipientRepository
from shared.repository.tournament import TournamentRepository
from shared.services.encounter.participants import active_teams
from shared.services.notifications import STAFF_PERMISSION, PersonalNotification, notify, notify_users

__all__ = ("ORGANIZER_DELAY", "captain_accounts", "notify_captains", "page_organizers")

#: How long the captains have to settle a contradiction themselves.
ORGANIZER_DELAY = timedelta(minutes=2)
#: A dispute left open longer than this is no longer news to an organizer appointed since.
_STALE_AFTER = timedelta(days=1)

_recipients = NotificationRecipientRepository()
_tournaments = TournamentRepository()


async def notify_captains(
    session: AsyncSession,
    encounter: Encounter,
    *,
    seats: Sequence[EncounterTeam],
    actor_auth_user_id: int | None,
    game: EncounterGame,
) -> None:
    """Tell every captain in the game that the claims for it contradict each other.

    All of them, not just the opponent — from inside the reconciliation none of
    them is known to be the wrong one. A series-level dispute has no such row:
    its captains learn the outcome from the response they are holding.

    Never commits — like every ``notify()`` caller, this runs inside the flow's
    own transaction so the rows and the dispute land together or not at all.
    """
    workspace_id = await _tournaments.get_workspace_id(session, encounter.tournament_id)
    for recipient in await captain_accounts(session, encounter, seats):
        await notify(
            session,
            kind="encounter.report_disputed",
            recipient_auth_user_id=recipient,
            source_workspace_id=workspace_id,
            actor_auth_user_id=actor_auth_user_id,
            payload={
                "encounter_id": encounter.id,
                "tournament_id": encounter.tournament_id,
                "game_id": game.id,
                "position": game.position,
                "map_id": game.map_id,
            },
        )


async def page_organizers(session: AsyncSession, now: datetime) -> None:
    """Page the organizers about every dispute still open ``ORGANIZER_DELAY`` after it began.

    A step of the reminders tick: who is due is read from the rows themselves,
    so a restart loses nothing and any number of replicas write each row once
    (``dedupe_key``). An organizer already told as a captain is skipped, or they
    would read the same event twice, in two voices -- whoever captains by now.
    """
    for encounter, workspace_id, game in await _due_disputes(session, now):
        seats = await active_teams(session, encounter.id)
        # The permission that can END a dispute (adopt a side, set the score); read
        # access would page spectators of the admin panel.
        staff = await _recipients.workspace_staff_auth_user_ids(session, workspace_id, *STAFF_PERMISSION)
        told = await _told_as_captain(session, game, staff) if game is not None else set()
        # ponytail: the dedupe key is the game (or the series), so once an organizer
        # has been paged about this position they are never paged about it again --
        # including after they reopen it and the captains disagree a second time.
        # Upgrade path is a key that carries the reopen generation, when reopening
        # turns out to be common enough that the silence is felt.
        dedupe_key = f"game:{game.id}" if game is not None else f"series:{encounter.id}"
        payload = {
            "encounter_id": encounter.id,
            "tournament_id": encounter.tournament_id,
            "game_id": None if game is None else game.id,
            # 0 is the series-level sentinel the inbox's ``plural`` selects
            # on; an absent key is not an ICU argument.
            "position": 0 if game is None else game.position,
            "team_names": [seat.name for seat in seats],
        }
        await notify_users(
            session,
            kind="encounter.dispute_review",
            notifications=[
                PersonalNotification(recipient, payload, dedupe_key, workspace_id)
                for recipient in staff
                if recipient not in told
            ],
        )


async def _told_as_captain(session: AsyncSession, game: EncounterGame, accounts: Sequence[int]) -> set[int]:
    """Which of ``accounts`` :func:`notify_captains` already told about this game."""
    rows = await session.scalars(
        sa.select(Notification.recipient_auth_user_id).where(
            Notification.recipient_auth_user_id.in_(accounts),
            Notification.kind == "encounter.report_disputed",
            Notification.payload_json["game_id"].as_integer() == game.id,
        )
    )
    return set(rows)


async def _due_disputes(session: AsyncSession, now: datetime) -> list[tuple[Encounter, int, EncounterGame | None]]:
    """``(encounter, workspace, game)`` of the disputes to page about; ``game`` is ``None`` for a series-level one.

    A dispute began when it was last ENTERED: re-filing a wrong score inside it
    journals no new ``game_disputed``, and its audit row starts from
    ``disputed``, so neither moves the deadline.

    Retiring a seat cancels its open games but leaves the series ``disputed``
    over the former line-up's reports, so a series is due only once every slot's
    current occupant first reported on the teams seated now that long ago.
    """
    event, audit = EncounterRoomEvent, EncounterResultAudit
    game_since = (
        sa.select(sa.func.max(event.created_at))
        .where(
            event.encounter_id == EncounterGame.encounter_id,
            event.action == "game_disputed",
            event.data["game_id"].as_integer() == EncounterGame.id,
        )
        .correlate(EncounterGame)
        .scalar_subquery()
    )
    series_since = (
        sa.select(sa.func.max(audit.created_at))
        .where(
            audit.encounter_id == Encounter.id,
            audit.to_result_status == EncounterResultStatus.DISPUTED,
            audit.from_result_status.is_distinct_from(EncounterResultStatus.DISPUTED),
        )
        .correlate(Encounter)
        .scalar_subquery()
    )
    due = (now - _STALE_AFTER, now - ORGANIZER_DELAY)
    seat = aliased(EncounterTeam)
    line_up_since = (
        sa.select(sa.func.max(seat.created_at))
        .where(seat.encounter_id == Encounter.id, seat.active.is_(True))
        .correlate(Encounter)
        .scalar_subquery()
    )

    def all_reported_by(moment: datetime) -> sa.ColumnElement[bool]:
        # From the journal: a report row keeps its ``created_at`` when it is re-filed about another line-up.
        reported = (
            sa.select(sa.func.count(sa.distinct(event.encounter_team_id)))
            .join(EncounterTeam, EncounterTeam.id == event.encounter_team_id)
            .where(
                event.encounter_id == Encounter.id,
                event.action == "series_reported",
                event.created_at.between(line_up_since, moment),
                EncounterTeam.active.is_(True),
            )
            .correlate(Encounter)
            .scalar_subquery()
        )
        return reported == Encounter.slot_count

    games = await session.execute(
        sa.select(Encounter, Tournament.workspace_id, EncounterGame)
        .join(Tournament, Tournament.id == Encounter.tournament_id)
        .join(EncounterGame, EncounterGame.encounter_id == Encounter.id)
        .where(
            EncounterGame.state == EncounterGameState.DISPUTED,
            # A result somebody decided settles its maps too, whatever state an import left them in.
            Encounter.result_status != EncounterResultStatus.CONFIRMED,
            game_since.between(*due),
        )
        .order_by(EncounterGame.id)
    )
    series = await session.execute(
        sa.select(Encounter, Tournament.workspace_id)
        .join(Tournament, Tournament.id == Encounter.tournament_id)
        .where(
            Encounter.result_status == EncounterResultStatus.DISPUTED,
            series_since <= now - ORGANIZER_DELAY,
            all_reported_by(now - ORGANIZER_DELAY),
            # A line-up seated later has a dispute of its own, however old the first one is.
            sa.or_(series_since >= now - _STALE_AFTER, sa.not_(all_reported_by(now - _STALE_AFTER))),
        )
        .order_by(Encounter.id)
    )
    return [
        *((encounter, workspace_id, game) for encounter, workspace_id, game in games.all()),
        *((encounter, workspace_id, None) for encounter, workspace_id in series.all()),
    ]


async def captain_accounts(session: AsyncSession, encounter: Encounter, seats: Sequence[EncounterTeam]) -> list[int]:
    """The accounts of the captains seated in the encounter."""
    captains: list[int] = []
    team_ids = [seat.team_id for seat in seats if seat.team_id is not None]
    if team_ids:
        rows = await session.execute(
            sa.select(User.auth_user_id)
            .join(Team, Team.captain_id == User.id)
            .where(Team.id.in_(team_ids), User.auth_user_id.is_not(None))
        )
        captains = [int(value) for value in rows.scalars()]
    if encounter.custom_game_id is None and any(seat.team_id is None for seat in seats):
        # A rosterless tournament seat (an individual-Swiss round team): its captain is the snapshot's.
        rows = await session.execute(
            sa.select(User.auth_user_id)
            .join(WorkspaceMember, WorkspaceMember.player_id == User.id)
            .join(EncounterTeamMember, EncounterTeamMember.workspace_member_id == WorkspaceMember.id)
            .join(EncounterTeam, EncounterTeam.id == EncounterTeamMember.encounter_team_id)
            .where(
                EncounterTeamMember.encounter_id == encounter.id,
                EncounterTeamMember.active.is_(True),
                EncounterTeamMember.is_captain.is_(True),
                EncounterTeam.team_id.is_(None),
                User.auth_user_id.is_not(None),
            )
        )
        captains += [int(value) for value in rows.scalars()]
    return captains
