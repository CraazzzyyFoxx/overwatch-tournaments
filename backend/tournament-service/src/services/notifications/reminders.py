"""The reminders tick: what time alone brings about, once a minute (``serve.py``, job ``reminders``).

Four reminders to the players themselves, the disputes the captains did not settle (``dispute_review.py``), and the
favourites pipeline (``favorites.py``). Every step reads who is due right now and writes through ``notify_users``, so
nothing here remembers what it has sent: the dedupe key does (``uq_notification_dedupe``), and a step may run on several
replicas, twice in a row, or late.

Each step has its own session and transaction: a failing one is logged and the others go on.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, time, timedelta
from functools import partial
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared import models
from shared.core.enums import EncounterStatus, FlowNodeKind, FlowNodeStatus, MixStatus
from shared.core.tournament_state import FINISHED_STATUSES, as_utc
from shared.repository.notification_recipients import NotificationRecipientRepository
from shared.services.notifications import PersonalNotification, notify_users
from src.services.encounter.dispute_review import page_organizers
from src.services.encounter.live import MATCH_LIMIT, room_began_at
from src.services.notifications import favorites
from src.services.notifications.lifecycle import PlayableMatch, lifecycle_notifier
from src.services.notifications.match_clock import SOON, is_ahead, is_public_pairing
from src.services.notifications.missing_logs import remind_missing_logs
from src.services.tournament.events import registration_node_label

__all__ = (
    "remind_check_in_closing",
    "remind_encounter_soon",
    "remind_mix_soon",
    "remind_tournament_tomorrow",
    "run_reminders",
)

#: When the evening before a tournament begins, on the community's clock.
_EVE = time(19)
_CLOSING_LEAD = timedelta(minutes=30)
#: ``encounter.scheduled`` for the same match this close to its start already was the reminder.
_JUST_TOLD = timedelta(minutes=30)
#: The tick may be this late and the message still say "in 15 minutes".
_ON_TIME = timedelta(minutes=2)

_recipients = NotificationRecipientRepository()


async def run_reminders(session_factory: async_sessionmaker[AsyncSession], *, now: datetime | None = None) -> None:
    steps: dict[str, Callable[[AsyncSession, datetime], Awaitable[None]]] = {
        # First: a match may be standing still until somebody decides.
        "encounter.dispute_review": page_organizers,
        "tournament.tomorrow": remind_tournament_tomorrow,
        "check_in.closing": remind_check_in_closing,
        "encounter.soon": remind_encounter_soon,
        "mix.soon": remind_mix_soon,
        "encounter.logs_missing": remind_missing_logs,
    }
    for kind in favorites.KINDS:
        steps[f"{kind} record"] = partial(favorites.record, kind=kind)
        steps[f"{kind} announce"] = partial(favorites.announce, kind=kind)
    for name, step in steps.items():
        try:
            async with session_factory() as session:
                # Read per step: the ones before it may have taken a while.
                await step(session, now or datetime.now(UTC))
                await session.commit()
        except Exception:  # noqa: BLE001 -- one broken step must not silence the others
            logger.exception("Reminder step failed", step=name)


async def remind_tournament_tomorrow(session: AsyncSession, now: datetime) -> None:
    """The evening before the start date, from 19:00 to midnight on the community's clock.

    ``start_date`` is a calendar day stored as UTC midnight, so the day is read in UTC and only the evening before it is
    local.
    """
    tournament = models.Tournament
    rows = await session.execute(
        sa.select(
            tournament.id, tournament.name, tournament.workspace_id, tournament.start_date, models.Workspace.timezone
        )
        .join(models.Workspace, models.Workspace.id == tournament.workspace_id)
        .where(
            tournament.status.not_in(FINISHED_STATUSES),
            # Wide enough for every timezone; the exact evening is decided below.
            tournament.start_date.between(now - timedelta(days=1), now + timedelta(days=2)),
        )
    )
    for tournament_id, name, workspace_id, start_date, timezone in rows.all():
        day = as_utc(start_date).date()
        local = now.astimezone(ZoneInfo(timezone))
        if local.date() != day - timedelta(days=1) or local.time() < _EVE:
            continue
        payload = {"tournament_id": tournament_id, "tournament_name": name}
        await notify_users(
            session,
            kind="tournament.tomorrow",
            notifications=[
                PersonalNotification(account, payload, f"tournament:{tournament_id}:{day.isoformat()}", workspace_id)
                for account in await _recipients.approved_auth_user_ids(session, tournament_id)
            ],
        )


async def remind_check_in_closing(session: AsyncSession, now: datetime) -> None:
    """Half an hour before the check-in ends, or half of the window when it is shorter than an hour."""
    node, window, tournament = models.FlowNode, models.FlowNodeSchedule, models.Tournament
    rows = await session.execute(
        sa.select(node.id, window.starts_at, window.ends_at, tournament.id, tournament.name, tournament.workspace_id)
        .join(window, sa.and_(window.node_id == node.id, window.phase == "check_in"))
        .join(tournament, tournament.id == node.tournament_id)
        .where(
            node.kind == FlowNodeKind.REGISTRATION,
            node.status == FlowNodeStatus.CHECK_IN,
            window.starts_at <= now,
            window.ends_at > now,
            window.ends_at <= now + _CLOSING_LEAD,
            tournament.status.not_in(FINISHED_STATUSES),
        )
    )
    for node_id, starts_at, ends_at, tournament_id, name, workspace_id in rows.all():
        if now < ends_at - min(_CLOSING_LEAD, (ends_at - starts_at) / 2):
            continue
        payload = {
            "tournament_id": tournament_id,
            "tournament_name": name,
            "node_name": await registration_node_label(session, tournament_id, node_id),
            "registration_node_id": node_id,
            "closes_at": ends_at,
        }
        await notify_users(
            session,
            kind="check_in.closing",
            notifications=[
                PersonalNotification(
                    account, payload, f"flow_node:{node_id}:{as_utc(ends_at).isoformat()}", workspace_id
                )
                for account in await _recipients.check_in_pending_auth_user_ids(session, node_id)
            ],
        )


async def remind_encounter_soon(session: AsyncSession, now: datetime) -> None:
    """15 minutes before a match, to both rosters; to a team still in its previous match, right after that one.

    Not to a player who left the tournament or was refused after the teams were formed.
    """
    encounter = models.Encounter
    began = room_began_at()
    due = await session.scalars(
        sa.select(encounter).where(
            encounter.tournament_id.is_not(None),
            encounter.scheduled_at > now - MATCH_LIMIT,
            encounter.scheduled_at <= now + SOON,
            encounter.started_at.is_(None),
            is_ahead(),
            # A room played through long before the match's time is not the match itself.
            sa.or_(began.is_(None), began < encounter.scheduled_at - SOON),
        )
    )
    matches = await lifecycle_notifier.playable(session, due.all())
    if not matches:
        return
    busy = await _teams_in_play(session, matches, now)
    told = await _just_told(session, matches)
    out = await _recipients.out_of_tournament(session, {match.payload["tournament_id"] for match in matches})
    notifications = []
    for match in matches:
        scheduled_at = match.payload["scheduled_at"]
        payload = {**match.payload, "delayed": scheduled_at - now < SOON - _ON_TIME}
        notifications += [
            PersonalNotification(account, payload, match.dedupe_key, match.workspace_id)
            for team_id, roster in match.rosters.items()
            if (match.encounter_id, team_id) not in busy
            for account in roster
            if (account, match.dedupe_key) not in told and (match.payload["tournament_id"], account) not in out
        ]
    await notify_users(session, kind="encounter.soon", notifications=notifications)


async def remind_mix_soon(session: AsyncSession, now: datetime) -> None:
    """At ``remind_at`` (the balancer sets it with the start) or as late as the start itself, to everybody on the roster
    by then: whoever signs up later has just seen the time.

    The due mixes stay locked until the step commits, so a close or a new time either came first or waits for the rows
    to be written. One a host is changing right now is left to the next tick. ``key_share``: a sign-up is no conflict.
    """
    game = models.CustomGame
    rows = await session.execute(
        sa.select(game.id, game.name, game.workspace_id, game.starts_at, game.remind_at)
        .where(game.remind_at <= now, game.starts_at > now, game.status.in_((MixStatus.DRAFT, MixStatus.BALANCED)))
        .with_for_update(skip_locked=True, key_share=True)
    )
    for mix_id, name, workspace_id, starts_at, remind_at in rows.all():
        payload = {"custom_game_id": mix_id, "mix_name": name, "scheduled_at": starts_at}
        await notify_users(
            session,
            kind="mix.soon",
            notifications=[
                PersonalNotification(
                    account, payload, f"custom_game:{mix_id}:{as_utc(starts_at).isoformat()}", workspace_id
                )
                for account in await _recipients.mix_roster_auth_user_ids(session, mix_id, signed_up_by=remind_at)
            ],
        )


async def _teams_in_play(session: AsyncSession, matches: list[PlayableMatch], now: datetime) -> set[tuple[int, int]]:
    """``(encounter_id, team_id)`` of ``matches`` whose team has another match of the tournament under way."""
    encounter, seat = models.Encounter, models.EncounterTeam
    began = room_began_at()
    rows = await session.execute(
        sa.select(
            seat.team_id,
            encounter.id,
            # A room opened ahead of time did not make the match start before its hour.
            sa.func.coalesce(encounter.started_at, sa.func.greatest(began, encounter.scheduled_at)).label("since"),
            sa.or_(encounter.started_at.is_not(None), began.is_not(None)).label("seen"),
        )
        .join(seat, seat.encounter_id == encounter.id)
        .where(
            seat.active.is_(True),
            seat.team_id.in_({team_id for match in matches for team_id in match.rosters}),
            encounter.status != EncounterStatus.COMPLETED,
            encounter.ended_at.is_(None),
            is_public_pairing(),
        )
    )
    playing = defaultdict(list)
    for team_id, encounter_id, since, seen in rows.all():
        if since is not None and now - MATCH_LIMIT < since <= now:
            playing[team_id].append((encounter_id, since, seen))
    return {
        (match.encounter_id, team_id)
        for match in matches
        for team_id in match.rosters
        for encounter_id, since, seen in playing[team_id]
        # With no sign of a start only an earlier hour counts, or two late matches would wait for each other.
        if encounter_id != match.encounter_id and (seen or since < match.payload["scheduled_at"])
    }


async def _just_told(session: AsyncSession, matches: list[PlayableMatch]) -> set[tuple[int, str]]:
    """``(account, dedupe_key)`` whose ``encounter.scheduled`` came so late that it was the reminder."""
    row = models.Notification
    starts = {match.dedupe_key: match.payload["scheduled_at"] for match in matches}
    told = await session.execute(
        sa.select(row.recipient_auth_user_id, row.dedupe_key, row.published_at).where(
            row.kind == "encounter.scheduled", row.dedupe_key.in_(starts), row.recipient_auth_user_id.is_not(None)
        )
    )
    return {(account, key) for account, key, at in told.all() if at > starts[key] - _JUST_TOLD}
