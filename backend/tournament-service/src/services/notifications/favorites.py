"""What starred players do, told to the people who starred them.

Two steps per kind. :func:`record` writes ``players.favorite_event`` for what has just happened to a player somebody
stars; :func:`announce` sends the events once their gathering window is over, one message per fan, tournament and kind.
The window is what turns ten approvals in a row into one message.

Both read the same query of what is true now (``_FACTS``). An event is recorded because the query has it, and announced
only if the query still has it: a withdrawn sign-up, a tournament hidden meanwhile, a stream that is over or whose
player took the consent back are dropped, not sent.

Once-only is the database's job. The unique key keeps one event per player, tournament, kind and day, and the row locks
of :func:`announce` give a tournament's due events to one replica, which stamps them in the transaction that writes the
messages; another one waits and finds them told.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from datetime import date, datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.enums import EncounterStatus
from shared.core.tournament_state import FINISHED_STATUSES
from shared.repository import FavoriteEventRepository, StreamTargetRepository
from shared.services.notifications import FAVORITE_PLAYERS_SHOWN, PersonalNotification, notify_users
from src.services.encounter.live import room_began_at
from src.services.notifications.match_clock import SOON, is_public_pairing
from src.services.prediction import predicted_team

__all__ = ("KINDS", "announce", "record")

#: An older event is history: the first tick after a deployment, or after a long stop, must not tell it.
_FRESH = timedelta(hours=1)
#: The poll sees a live channel every minute by default; one not seen for this long is over.
_STILL_LIVE = timedelta(minutes=5)
#: A finish long after the tournament's last day is an old result being corrected.
_LATE_FINISH = timedelta(days=7)
#: The ``day`` of an event a tournament can have only once.
_ONCE = date(1970, 1, 1)

_events = FavoriteEventRepository()
_streams = StreamTargetRepository()


def _tellable() -> list[sa.ColumnElement[bool]]:
    """``Tournament`` (with its ``Workspace``) that anybody may hear about: public, in a public community."""
    return [models.Tournament.is_hidden.is_(False), models.Workspace.is_hidden.is_(False)]


def _starred(player_id: sa.ColumnElement[int]) -> sa.ColumnElement[bool]:
    return player_id.in_(sa.select(models.FavoritePlayer.player_id))


def _local_day(at: sa.ColumnElement[datetime]) -> sa.ColumnElement[date]:
    return sa.cast(sa.func.timezone(models.Workspace.timezone, at), sa.Date)


def _registered(now: datetime) -> sa.Select:
    """The player's first approval among the ones that stand.

    Not where the participants list is hidden: a fan must not learn from a message who signed up. The rosters, matches
    and places that follow are public on the site either way.
    """
    registration, entry, member = models.Registration, models.RegistrationEntry, models.WorkspaceMember
    form = models.RegistrationForm
    return (
        sa.select(
            registration.tournament_id,
            member.player_id,
            sa.literal(_ONCE, sa.Date).label("day"),
            # A sheet import approves without a review.
            sa.func.min(sa.func.coalesce(entry.reviewed_at, entry.created_at)).label("occurred_at"),
        )
        .join(entry, entry.registration_id == registration.id)
        .join(member, member.id == registration.workspace_member_id)
        .join(models.Tournament, models.Tournament.id == registration.tournament_id)
        .join(models.Workspace, models.Workspace.id == models.Tournament.workspace_id)
        .where(
            entry.status == "approved",
            entry.deleted_at.is_(None),
            registration.deleted_at.is_(None),
            models.Tournament.status.not_in(FINISHED_STATUSES),
            ~sa.exists().where(form.tournament_id == registration.tournament_id, form.hide_registrations.is_(True)),
            _starred(member.player_id),
            *_tellable(),
        )
        .group_by(registration.tournament_id, member.player_id)
    )


def _playing(now: datetime) -> sa.Select:
    """The player's matches that are about to start or have started, and are not over.

    The unique key keeps the first one of the day the match is on, which a match soon after midnight does not share with
    its own reminder. A match without a time counts from its start.
    """
    encounter, seat, member = models.Encounter, models.EncounterTeam, models.WorkspaceMember
    started = sa.func.coalesce(encounter.started_at, room_began_at())
    occurred_at = sa.func.coalesce(encounter.scheduled_at - SOON, started)
    due = (
        sa.select(
            encounter.id,
            encounter.tournament_id,
            _local_day(sa.func.coalesce(encounter.scheduled_at, started)).label("day"),
            occurred_at.label("occurred_at"),
        )
        .join(models.Tournament, models.Tournament.id == encounter.tournament_id)
        .join(models.Workspace, models.Workspace.id == models.Tournament.workspace_id)
        .where(
            models.Tournament.status.not_in(FINISHED_STATUSES),
            encounter.status != EncounterStatus.COMPLETED,
            encounter.ended_at.is_(None),
            is_public_pairing(),
            occurred_at <= now,
            *_tellable(),
        )
        .cte("due")
    )
    # A team seat is its roster; a seat without a team (individual Swiss) carries its own.
    lineup = sa.union(
        sa.select(due.c.id.label("encounter_id"), models.Player.workspace_member_id)
        .join(seat, seat.encounter_id == due.c.id)
        .join(models.Player, models.Player.team_id == seat.team_id)
        .where(seat.active.is_(True)),
        sa.select(due.c.id, models.EncounterTeamMember.workspace_member_id)
        .join(seat, seat.encounter_id == due.c.id)
        .join(models.EncounterTeamMember, models.EncounterTeamMember.encounter_team_id == seat.id)
        .where(seat.active.is_(True), seat.team_id.is_(None)),
    ).subquery("lineup")
    return (
        sa.select(due.c.tournament_id, member.player_id, due.c.day, due.c.occurred_at, due.c.id.label("encounter_id"))
        .join(lineup, lineup.c.encounter_id == due.c.id)
        .join(member, member.id == lineup.c.workspace_member_id)
        .where(_starred(member.player_id))
    )


def _live(now: datetime) -> sa.Select:
    """Broadcasts going on right now whose channel the player lets us show (``StreamTargetRepository``)."""
    stream = models.StreamSession
    seen = stream.last_seen_at >= now - _STILL_LIVE
    consented = _streams.consented_channels(sa.select(stream.tournament_id).where(seen))
    return (
        sa.select(
            stream.tournament_id,
            stream.user_id.label("player_id"),
            _local_day(stream.started_at).label("day"),
            stream.started_at.label("occurred_at"),
            stream.channel,
        )
        .join(models.Tournament, models.Tournament.id == stream.tournament_id)
        .join(models.Workspace, models.Workspace.id == models.Tournament.workspace_id)
        .where(
            seen,
            sa.exists().where(
                consented.c.tournament_id == stream.tournament_id,
                consented.c.player_id == stream.user_id,
                sa.or_(
                    consented.c.login == stream.channel,
                    # A verified account survives a channel rename.
                    consented.c.provider_user_id == stream.broadcaster_id,
                ),
            ),
            models.Tournament.status.not_in(FINISHED_STATUSES),
            _starred(stream.user_id),
            *_tellable(),
        )
    )


def _placed(now: datetime) -> sa.Select:
    """The top three of finished tournaments, from the table predictions are settled by (``participant_result``).

    ``shortcut:`` a tournament's finish is the completion of its last node, so one that ended by an organizer settling a
    tie over an hour later goes untold; give ``Tournament`` a ``finished_at`` if that happens.
    """
    result, member, node = models.ParticipantResult, models.WorkspaceMember, models.FlowNode
    finished_at = (
        sa.select(sa.func.max(node.completed_at))
        .where(node.tournament_id == result.tournament_id)
        .correlate(result)
        .scalar_subquery()
    )
    return (
        sa.select(
            result.tournament_id,
            member.player_id,
            sa.literal(_ONCE, sa.Date).label("day"),
            finished_at.label("occurred_at"),
            result.placement.label("place"),
        )
        .join(member, member.id == result.workspace_member_id)
        .join(models.Tournament, models.Tournament.id == result.tournament_id)
        .join(models.Workspace, models.Workspace.id == models.Tournament.workspace_id)
        .outerjoin(models.Team, models.Team.id == result.final_team_id)
        .where(
            result.placement.between(1, 3),
            # Without a final table a member of an earlier formation's team keeps that team's place in its own field.
            sa.or_(result.source_node_id.is_not(None), predicted_team()),
            models.Tournament.is_finished.is_(True),
            sa.or_(models.Tournament.end_date.is_(None), models.Tournament.end_date > now - _LATE_FINISH),
            _starred(member.player_id),
            *_tellable(),
        )
    )


#: kind -> what is true of starred players at ``now``: ``(tournament_id, player_id, day, occurred_at)`` and the kind's
#: own detail, and how long the kind gathers events into one message.
_FACTS: dict[str, tuple[Callable[[datetime], sa.Select], timedelta]] = {
    "favorite.registered": (_registered, timedelta(minutes=10)),
    "favorite.playing": (_playing, timedelta(minutes=2)),
    "favorite.live": (_live, timedelta(minutes=2)),
    "favorite.placed": (_placed, timedelta(minutes=2)),
}
KINDS: tuple[str, ...] = tuple(_FACTS)


async def record(session: AsyncSession, now: datetime, *, kind: str) -> None:
    """Write the events of the last hour that somebody is waiting to hear of. Never commits."""
    facts = _FACTS[kind][0](now).subquery("facts")
    await _events.record(session, kind=kind, facts=facts, since=now - _FRESH, until=now)


async def announce(session: AsyncSession, now: datetime, *, kind: str) -> None:
    """Send the events of every tournament whose oldest one has waited out the window. Never commits."""
    read_facts, window = _FACTS[kind]
    events = await _events.lock_due(session, kind=kind, before=now - window)
    if not events:
        return

    facts = read_facts(now).subquery("facts")
    rows = await session.execute(
        sa.select(facts)
        .where(
            facts.c.tournament_id.in_({row.tournament_id for row in events}),
            facts.c.player_id.in_({row.player_id for row in events}),
        )
        .order_by(facts.c.occurred_at)
    )
    # The latest wins: a match nobody closed this morning is not the one that is starting.
    details = {(row.tournament_id, row.player_id, row.day): row for row in rows.all()}
    standing = {
        row.id: detail
        for row in events
        if (detail := details.get((row.tournament_id, row.player_id, row.day))) is not None
    }
    untrue = [row.id for row in events if row.id not in standing]
    if untrue:
        # Deleted, not stamped: nobody was told, so it may still happen (the match was moved, the stream came back).
        await _events.drop(session, untrue)
    if standing:
        await notify_users(session, kind=kind, notifications=await _messages(session, standing))
        await _events.stamp(session, standing, announced_at=now)


async def _messages(session: AsyncSession, standing: dict[int, sa.Row]) -> list[PersonalNotification]:
    """One message per fan and tournament over the events that still hold: event id -> its fact."""
    heard: defaultdict[tuple[int, int], list[sa.Row]] = defaultdict(list)
    for account, event_id in await _events.fans(session, standing):
        heard[account, standing[event_id].tournament_id].append(standing[event_id])
    if not heard:
        return []

    names = dict(
        (
            await session.execute(
                sa.select(models.User.id, models.User.name).where(
                    models.User.id.in_({row.player_id for row in standing.values()})
                )
            )
        ).all()
    )
    tournaments = {
        row.id: row
        for row in await session.execute(
            sa.select(models.Tournament.id, models.Tournament.name, models.Tournament.workspace_id).where(
                models.Tournament.id.in_({tournament_id for _account, tournament_id in heard})
            )
        )
    }
    return [
        PersonalNotification(
            account,
            _payload(tournaments[tournament_id], details, names),
            source_workspace_id=tournaments[tournament_id].workspace_id,
        )
        for (account, tournament_id), details in heard.items()
    ]


def _payload(tournament: sa.Row, details: list[sa.Row], names: dict[int, str]) -> dict:
    details = sorted(details, key=lambda row: (getattr(row, "place", 0), names[row.player_id].casefold()))
    shown = details[:FAVORITE_PLAYERS_SHOWN]
    payload = {
        "tournament_id": tournament.id,
        "tournament_name": tournament.name,
        "player_ids": [row.player_id for row in shown],
        "player_names": [names[row.player_id] for row in shown],
        "count": len(details),
    }
    encounters = {getattr(row, "encounter_id", None) for row in details}
    if len(encounters) == 1:
        payload["encounter_id"] = encounters.pop()
    if len(details) == 1:
        payload["channel"] = getattr(details[0], "channel", None)
    if hasattr(details[0], "place"):
        payload["places"] = [row.place for row in shown]
    return payload
