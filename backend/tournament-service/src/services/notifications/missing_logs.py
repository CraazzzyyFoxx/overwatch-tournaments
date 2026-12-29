"""``encounter.logs_missing``: a step of the reminders tick (``reminders.py``) that asks both captains for the logs of a
match that is over and has maps without statistics.

Whoever is not told now is looked at again on the next tick, until ``MATCH_LIMIT`` after the end: a log still waiting for
its match may find one, and then only the rest is missing.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Sequence
from datetime import datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.chrono import played_at_expr
from shared.core.enums import EncounterGameState, EncounterResultSource, EncounterResultStatus, EncounterStatus
from shared.disciplines import DISCIPLINES
from shared.repository.notification_recipients import NotificationRecipientRepository
from shared.services.notifications import PersonalNotification, notify_users
from shared.services.tournament.visibility import visible_tournaments_predicate
from src.services.encounter.dispute_review import captain_accounts
from src.services.encounter.live import MATCH_LIMIT
from src.services.notifications.match_clock import is_public_pairing

__all__ = ("remind_missing_logs",)

#: How long after the result the logs may still come unasked.
_GRACE = timedelta(minutes=10)
_WAITING = (models.IngestJobStatus.PENDING, models.IngestJobStatus.PROCESSING, models.IngestJobStatus.AWAITING_LINK)

_recipients = NotificationRecipientRepository()


async def remind_missing_logs(session: AsyncSession, now: datetime) -> None:
    due = await _just_ended(session, now)
    if not due:
        return
    ids = [encounter.id for encounter, _name, _ended_at in due]
    seats: defaultdict[int, list[models.EncounterTeam]] = defaultdict(list)
    seat = models.EncounterTeam
    for row in await session.scalars(
        sa.select(seat).where(seat.encounter_id.in_(ids), seat.active.is_(True)).order_by(seat.slot)
    ):
        seats[row.encounter_id].append(row)
    # What a seat replaced since then has played counts for nobody, as in ``refresh_from_games``.
    retired = sa.select(seat.id).where(seat.encounter_id.in_(ids), seat.active.is_(False))
    line, side = models.EncounterGameTeam, models.StatsMatchTeam
    game, map_ = models.EncounterGame, models.CatalogEntity
    games: defaultdict[int, list[tuple[int, int | None, str | None]]] = defaultdict(list)
    for encounter_id, *played in await session.execute(
        sa.select(game.encounter_id, game.id, game.map_id, map_.name)
        .outerjoin(map_, map_.id == game.map_id)
        .where(
            game.encounter_id.in_(ids),
            game.state == EncounterGameState.CONFIRMED,
            ~sa.exists().where(line.game_id == game.id, line.encounter_team_id.in_(retired)),
        )
        .order_by(game.position)
    ):
        games[encounter_id].append(tuple(played))
    match = models.StatsMatch
    parsed: defaultdict[int, list[tuple[int | None, int]]] = defaultdict(list)
    for encounter_id, *observed in await session.execute(
        sa.select(match.encounter_id, match.encounter_game_id, match.map_entity_id).where(
            match.encounter_id.in_(ids),
            ~sa.exists().where(side.match_id == match.id, side.encounter_team_id.in_(retired)),
        )
    ):
        parsed[encounter_id].append(tuple(observed))
    event, audit = models.EncounterRoomEvent, models.EncounterResultAudit
    technical = set(
        await session.scalars(
            sa.select(event.encounter_id).where(
                event.encounter_id.in_(ids),
                event.action == "technical_loss",
                # Its own journal row is of the same transaction, hence of the same time; a later one is another result.
                ~sa.exists().where(audit.encounter_id == event.encounter_id, audit.created_at > event.created_at),
            )
        )
    )
    # From the journal: a report itself may still be edited once the result stands. Of several rows the last one is kept.
    encounter_ = models.Encounter
    claimed: dict[int, int] = dict(
        (
            await session.execute(
                sa.select(event.encounter_id, event.data["games_played"].as_integer())
                .join(encounter_, encounter_.id == event.encounter_id)
                .join(
                    audit,
                    sa.and_(audit.encounter_id == encounter_.id, audit.result_version == encounter_.result_version),
                )
                .where(
                    event.encounter_id.in_(ids),
                    event.action == "series_reported",
                    event.created_at <= audit.created_at,
                    sa.or_(
                        event.encounter_team_id == audit.adopted_team_id,
                        sa.and_(
                            encounter_.result_source == EncounterResultSource.SERIES_CLAIM,
                            event.encounter_team_id.not_in(retired),
                        ),
                    ),
                )
                .order_by(event.id)
            )
        )
        .tuples()
        .all()
    )
    tournament_ids = {encounter.tournament_id for encounter, _name, _ended_at in due}
    channel = models.TournamentDiscordChannel
    channels = dict(
        (
            await session.execute(
                sa.select(channel.tournament_id, channel.channel_id).where(
                    channel.tournament_id.in_(tournament_ids), channel.is_active.is_(True)
                )
            )
        )
        .tuples()
        .all()
    )
    out = await _recipients.out_of_tournament(session, tournament_ids)

    notifications = []
    for encounter, tournament_name, ended_at in due:
        teams = seats[encounter.id]
        confirmed = games[encounter.id]
        played = len(confirmed)
        if encounter.id not in technical:
            played = max(played, _series_length(encounter, teams, claimed.get(encounter.id)))
        missing, maps = _missing(played, confirmed, parsed[encounter.id])
        if missing <= 0 or await _log_is_waiting(session, encounter, teams, since=ended_at - MATCH_LIMIT):
            continue
        channel_id = channels.get(encounter.tournament_id)
        payload = {
            "encounter_id": encounter.id,
            "tournament_id": encounter.tournament_id,
            "tournament_name": tournament_name,
            "team_names": [team.name for team in teams],
            "missing": missing,
            "maps": maps,
            "log_channel_id": None if channel_id is None else str(channel_id),
        }
        notifications += [
            PersonalNotification(account, payload, f"encounter:{encounter.id}", encounter.workspace_id)
            for account in await captain_accounts(session, encounter, teams)
            if (encounter.tournament_id, account) not in out
        ]
    await notify_users(session, kind="encounter.logs_missing", notifications=notifications)


async def _just_ended(session: AsyncSession, now: datetime) -> list[tuple[models.Encounter, str, datetime]]:
    """``(match, tournament name, when it ended)`` of the matches whose captains may be asked now, told ones aside."""
    encounter, tournament, audit = models.Encounter, models.Tournament, models.EncounterResultAudit
    # Not ``confirmed_at`` alone: a correction months later moves it.
    first_confirmed = (
        sa.select(sa.func.min(audit.created_at))
        .where(audit.encounter_id == encounter.id, audit.to_result_status == EncounterResultStatus.CONFIRMED)
        .correlate(encounter)
        .scalar_subquery()
    )
    ended_at = played_at_expr(first_confirmed)
    told, room = models.Notification, models.ScrimRoom
    rows = await session.execute(
        sa.select(encounter, tournament.name, ended_at)
        .join(tournament, tournament.id == encounter.tournament_id)
        .where(
            encounter.status == EncounterStatus.COMPLETED,
            encounter.confirmed_at.between(now - MATCH_LIMIT, now - _GRACE),
            ended_at > now - MATCH_LIMIT,
            # Written down together with its result (an imported bracket): it was played nobody knows when.
            first_confirmed > encounter.created_at,
            encounter.discipline.in_([code for code, spec in DISCIPLINES.items() if "upload" in spec.ingestors]),
            encounter.slot_count == 2,
            encounter.scoring_preset == "wins",
            visible_tournaments_predicate(None),
            is_public_pairing(),
            ~sa.exists().where(room.tournament_id == encounter.tournament_id),
            ~sa.exists().where(
                told.kind == "encounter.logs_missing",
                told.dedupe_key == sa.func.concat("encounter:", encounter.id),
            ),
        )
        .order_by(encounter.id)
    )
    return list(rows.tuples().all())


def _series_length(encounter: models.Encounter, seats: Sequence[models.EncounterTeam], claimed: int | None) -> int:
    """How many maps the score of a series entered as a whole stands for; 0 when it does not say.

    ``claimed``: the number in the captains' reports this result was taken from, draws included. A score that does not
    end the series (1:0 in a Bo3) is how organizers write down a team that did not come.
    """
    if claimed is not None:
        return claimed
    if encounter.result_source == EncounterResultSource.GAMES:
        return 0
    wins = [int(seat.score) for seat in seats]
    ended = sum(wins) >= encounter.best_of or max(wins) * 2 > encounter.best_of
    return sum(wins) if ended else 0


def _missing(
    played: int, games: Sequence[tuple[int, int | None, str | None]], parsed: Sequence[tuple[int | None, int]]
) -> tuple[int, list[str]]:
    """How many of the ``played`` maps have no statistics, and the names of those that are known.

    ``games``: ``(id, map, map name)`` of the recorded ones; ``parsed``: ``(game, map)`` of the match's statistics.
    """
    recorded = {game_id for game_id, _map_id, _name in games}
    bound = {game_id for game_id, _map_id in parsed}
    # Statistics of the match without a recorded game: of the game on the same map, else of a map nobody recorded.
    spare = [map_id for game_id, map_id in parsed if game_id not in recorded]
    without = []
    for game_id, map_id, name in games:
        if game_id in bound:
            continue
        if map_id in spare:
            spare.remove(map_id)
        else:
            without.append(name)
    missing = played - len(games) + len(without) - len(spare)
    names = [name for name in without if name is not None]
    # More names than maps missing: a log nobody could place covers one of them, so only the number is certain.
    return missing, names if len(names) <= missing else []


async def _log_is_waiting(
    session: AsyncSession, encounter: models.Encounter, seats: Collection[models.EncounterTeam], *, since: datetime
) -> bool:
    """Whether a log that is uploaded and not placed yet may be of this match.

    Only a log filed under another match, or sent by somebody who plays for another team, is surely not.
    """
    job, player, member = models.IngestJob, models.Player, models.WorkspaceMember
    rostered = sa.exists().where(
        player.tournament_id == encounter.tournament_id,
        player.workspace_member_id == member.id,
        member.player_id == job.uploader_user_id,
    )
    ours = player.team_id.in_([seat.team_id for seat in seats if seat.team_id is not None])
    elsewhere = sa.and_(rostered.where(player.team_id.is_not(None), ~ours), ~rostered.where(ours))
    return bool(
        await session.scalar(
            sa.select(
                sa.exists().where(
                    job.hint_tournament_id == encounter.tournament_id,
                    job.status.in_(_WAITING),
                    sa.or_(
                        job.hint_encounter_id == encounter.id,
                        sa.and_(job.hint_encounter_id.is_(None), job.created_at > since, ~elsewhere),
                    ),
                )
            )
        )
    )
