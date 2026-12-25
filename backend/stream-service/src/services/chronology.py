"""Read model for the VOD chronology: which matches each past broadcast shows, and where.

Sources, all batched (a fixed number of statements per read, never one per VOD or per encounter):

* ``stream.session`` — broadcasts the poll tick saw live whose VOD Helix resolved and has not reported gone;
* consent — ``StreamTargetsService.participant_channels_bulk``, the same approved-registration + opt-in + veto
  rules the poll tick polls by, applied NOW rather than when the broadcast was recorded: a player who withdrew
  consent disappears from past broadcasts too;
* players and teams — ``StreamTargetRepository.list_roster``, ranked by ``publishable_players`` exactly as the
  live block ranks them; every team the player is rostered on counts for chapters (a substitute on two teams
  gets both);
* timings — ``StreamChronologyRepository``: the logs (start, file name, upload), the series positions and their
  results, the pre-game room's round ends and opening, the organizer's times. Which of them a chapter is cut from
  is ``src.domain.chronology``'s rule.

The read of one encounter also carries the recording of the tournament's own broadcast (``_official``). Nobody has to
consent to that one, and the tournament's POV stream delay does not shift it: the delay is what the rules demand of
the players, whose streams would give their team away, while the caster's scenes and marks go out as he makes them.

READ-ONLY: the only writer of ``stream.session`` is the poll tick.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Iterable
from dataclasses import asdict
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.repository import StreamChronologyRepository, StreamSessionRepository, StreamTargetRepository
from shared.repository.stream_session import ChronologyEncounterRow, ChronologyMemberSeatRow, ChronologySeriesRow
from src.domain.chronology import (
    Chapter,
    EncounterTiming,
    LoggedMap,
    Moment,
    OnAir,
    PlayedGame,
    broadcast_chapters,
    chapters,
)
from src.schemas.stream import StreamChapterRead, StreamPlayerRead, StreamVodRead, StreamVodsRead
from src.services.targets import StreamTargetsService, platform_from_url
from src.services.tournament_streams import display_channel, publishable_players

__all__ = ("StreamChronologyReader", "stream_chronology_reader")


def _twitch_vod(
    vod_id: str,
    channel: str,
    started_at: datetime,
    ended_at: datetime,
    player: StreamPlayerRead | None,
    found: Iterable[Chapter],
) -> StreamVodRead:
    return StreamVodRead(
        vod_id=vod_id,
        url=f"https://www.twitch.tv/videos/{vod_id}",
        channel=channel,
        started_at=started_at,
        ended_at=ended_at,
        player=player,
        chapters=[StreamChapterRead(**asdict(chapter)) for chapter in found],
    )


class StreamChronologyReader:
    """Assembles the chronology of one tournament's POV VODs, or of everything that shows one encounter."""

    def __init__(
        self,
        *,
        targets: StreamTargetsService = StreamTargetsService(),
        rosters: StreamTargetRepository = StreamTargetRepository(),
        sessions: StreamSessionRepository = StreamSessionRepository(),
        chronology: StreamChronologyRepository = StreamChronologyRepository(),
    ) -> None:
        self._targets = targets
        self._rosters = rosters
        self._sessions = sessions
        self._chronology = chronology

    async def encounter_tournament_id(self, session: AsyncSession, encounter_id: int) -> int | None:
        """The encounter's tournament; ``None`` for a mix's encounter. 404 for an unknown encounter."""
        owner = await self._chronology.encounter_owner(session, encounter_id)
        if owner is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Encounter not found")
        return owner.tournament_id

    async def build(
        self, session: AsyncSession, tournament_id: int, *, encounter_id: int | None = None
    ) -> StreamVodsRead:
        """Every alive VOD of a consenting participant with at least one chapter.

        Tournament-wide: newest broadcast first, participants only. With ``encounter_id``: only that encounter's
        chapters, the tournament's own recordings first, then the participants' ordered by (team name, player name,
        start). Caller MUST have gated visibility already.
        """
        participants = await self._participants(session, tournament_id, encounter_id=encounter_id)
        if encounter_id is None:
            return StreamVodsRead(vods=participants)
        return StreamVodsRead(vods=[*await self._official(session, tournament_id, encounter_id), *participants])

    async def _official(self, session: AsyncSession, tournament_id: int, encounter_id: int) -> list[StreamVodRead]:
        """The recordings of the tournament's own broadcast that show the encounter, oldest first."""
        recorded = await self._sessions.list_official_vods(session, tournament_id)
        on_air = await self._chronology.on_air(session, encounter_id)
        if not recorded and not on_air:
            return []
        series = await self._chronology.series(session, encounter_id)
        timing = (await self._timings(session, [series]))[encounter_id]
        moments = [Moment(*row) for row in await self._chronology.moments(session, encounter_id)]

        vods: list[StreamVodRead] = []
        for row in recorded:
            if row.with_scenes:
                found = broadcast_chapters(
                    timing,
                    on_air=[OnAir(stretch.started_at, stretch.ended_at) for stretch in on_air],
                    moments=moments,
                    started_at=row.started_at,
                    last_seen_at=row.last_seen_at,
                )
            else:
                found = chapters([timing], started_at=row.started_at, last_seen_at=row.last_seen_at, delay_s=0)
            if found:
                vods.append(_twitch_vod(row.vod_id, row.channel, row.started_at, row.last_seen_at, None, found))
        if vods:
            return vods

        # Nobody polls the other platforms, so OBS's own start is the zero there and the channel is the only link.
        started = sorted({row.broadcast_started_at for row in on_air if row.broadcast_started_at is not None})
        if not started:
            return []
        links = await self._targets.official_stream_links(session, tournament_id)
        link = next((link for link in links if platform_from_url(link.url) != "twitch"), None)
        if link is None:
            return []
        now = datetime.now(UTC)
        for broadcast_started_at in started:
            shown = [
                OnAir(row.started_at, row.ended_at)
                for row in on_air
                if row.broadcast_started_at == broadcast_started_at
            ]
            # Nobody saw the broadcast end: it lasted at least until the match went off air.
            ended_at = max(stretch.until(now) for stretch in shown)
            found = broadcast_chapters(
                timing, on_air=shown, moments=moments, started_at=broadcast_started_at, last_seen_at=ended_at
            )
            if found:
                vods.append(
                    StreamVodRead(
                        vod_id=None,
                        url=link.url,
                        channel=display_channel(link.url, link.label),
                        started_at=broadcast_started_at,
                        ended_at=ended_at,
                        player=None,
                        chapters=[StreamChapterRead(**asdict(chapter)) for chapter in found],
                    )
                )
        return vods

    async def _participants(
        self, session: AsyncSession, tournament_id: int, *, encounter_id: int | None
    ) -> list[StreamVodRead]:
        recorded = await self._sessions.list_alive_vods(session, tournament_id)
        if not recorded:
            return []
        consenting = {
            channel.player_id
            for channel in (await self._targets.participant_channels_bulk(session, [tournament_id])).get(
                tournament_id, []
            )
        }
        recorded = [row for row in recorded if row.user_id in consenting]
        if not recorded:
            return []

        roster = await self._rosters.list_roster(session, tournament_id, {row.user_id for row in recorded})
        players = publishable_players(roster)
        teams_of: dict[int, set[int]] = defaultdict(set)
        for row in roster:
            if row.stream_visible is not False and row.team_id is not None:
                teams_of[row.user_id].add(row.team_id)

        seats = await self._chronology.team_encounters(
            session, tournament_id, {team for teams in teams_of.values() for team in teams}, encounter_id=encounter_id
        )
        # A stage with no tournament roster (individual_swiss) has no team to seat: its participants are the
        # members of the seats, found through their workspace member.
        member_seats = await self._chronology.member_encounters(
            session, tournament_id, set(players), encounter_id=encounter_id
        )
        timings = await self._timings(session, [*seats, *member_seats])
        encounters_of_team: dict[int, set[int]] = defaultdict(set)
        encounters_of_user: dict[int, set[int]] = defaultdict(set)
        for seat in seats:
            encounters_of_team[seat.team_id].add(seat.encounter_id)
        for member_seat in member_seats:
            encounters_of_user[member_seat.user_id].add(member_seat.encounter_id)
        delay_s = await self._chronology.pov_stream_delay_s(session, tournament_id)

        vods: list[StreamVodRead] = []
        for row in recorded:
            player = players.get(row.user_id)
            if player is None:
                continue
            played = {e for team in teams_of[row.user_id] for e in encounters_of_team[team]}
            played |= encounters_of_user[row.user_id]
            found = chapters(
                (timings[e] for e in played),
                started_at=row.started_at,
                last_seen_at=row.last_seen_at,
                delay_s=delay_s,
            )
            if found:
                vods.append(_twitch_vod(row.vod_id, row.channel, row.started_at, row.last_seen_at, player, found))

        if encounter_id is not None:
            # The query already returns newest first, which is the tournament-wide order.
            vods.sort(
                key=lambda vod: (vod.player.team.name if vod.player.team else "", vod.player.name, vod.started_at)
            )
        return vods

    async def _timings(
        self,
        session: AsyncSession,
        encounters: Collection[ChronologyEncounterRow | ChronologyMemberSeatRow | ChronologySeriesRow],
    ) -> dict[int, EncounterTiming]:
        """Everything that says when the encounters and their maps were played, keyed by encounter."""
        encounter_ids = {row.encounter_id for row in encounters}
        maps: dict[int, list[LoggedMap]] = defaultdict(list)
        for logged in await self._chronology.logged_maps(session, encounter_ids):
            maps[logged.encounter_id].append(
                LoggedMap(
                    position=logged.map_position,
                    map_name=logged.map_name,
                    played_at=logged.played_at,
                    duration_s=logged.duration_s,
                    uploaded_at=logged.uploaded_at,
                    filename=logged.filename,
                    round_clocks={int(number): clock for number, clock in (logged.round_clocks or {}).items()},
                    match_id=logged.match_id,
                )
            )
        games: dict[int, list[PlayedGame]] = defaultdict(list)
        for game in await self._chronology.games(session, encounter_ids):
            games[game.encounter_id].append(
                PlayedGame(position=game.position, map_name=game.map_name, confirmed_at=game.confirmed_at)
            )
        round_ends: dict[int, dict[int, datetime]] = defaultdict(dict)
        for row in await self._chronology.round_ends(session, encounter_ids):
            round_ends[row.encounter_id][row.round] = row.ended_at
        pregame = {row.encounter_id: row for row in await self._chronology.pregame_starts(session, encounter_ids)}

        timings: dict[int, EncounterTiming] = {}
        for encounter in encounters:
            room = pregame.get(encounter.encounter_id)
            timings[encounter.encounter_id] = EncounterTiming(
                encounter_id=encounter.encounter_id,
                name=encounter.name,
                started_at=encounter.started_at,
                ended_at=encounter.ended_at,
                confirmed_at=encounter.confirmed_at,
                room_opened_at=room.room_opened_at if room else None,
                last_ready_at=room.last_ready_at if room else None,
                maps=tuple(maps[encounter.encounter_id]),
                games=tuple(games[encounter.encounter_id]),
                round_ends=round_ends[encounter.encounter_id],
            )
        return timings


stream_chronology_reader = StreamChronologyReader()
