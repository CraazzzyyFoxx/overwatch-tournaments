"""The VOD chronology end to end on real PostgreSQL: the session upsert and VOD stamps, the chronology SQL, and the
two RPC reads' JSON. One rolled-back transaction; skipped when the test database is unreachable.

Consent (``participant_channels_bulk``) is stubbed: its queries are guarded in ``backend/tests/test_stream_repository.py``,
and stubbing it to include a vetoed player is what proves the roster veto drops that player on its own.
"""

from __future__ import annotations

import asyncio
import sys
import uuid
from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.errors import BaseAPIException
from shared.models.stats.ingest import IngestJobStatus
from shared.models.stream.cast import CastMatch, CastMoment
from shared.repository import StreamChronologyRepository, StreamSessionObservation, StreamSessionRepository
from shared.repository.stream_session import ChronologyPregameRow
from shared.schemas.settings import StreamCollectionConfig
from shared.testing import create_test_async_engine, ensure_test_postgres
from src.rpc import reads
from src.services import helix, poller
from src.services.chronology import stream_chronology_reader
from src.services.targets import ParticipantChannel, TournamentPollTarget

T0 = datetime(2026, 10, 25, 17, 0, tzinfo=UTC)
DISCIPLINE = "overwatch"
#: The second of a recording begun at T0 where Busan's play is: its log began an hour in, then 17 s of loading and 66 s
#: of its log.
BUSAN = 3600 + 17 + 66


def _at(minutes: float) -> datetime:
    return T0 + timedelta(minutes=minutes)


class ChronologyDbTest(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = AsyncSession(self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint")
        self.tag = uuid.uuid4().hex[:10]
        self.sessions = StreamSessionRepository()

    async def asyncTearDown(self) -> None:
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    async def _add(self, *rows: object) -> None:
        self.session.add_all(rows)
        await self.session.flush()

    async def _seed(self) -> None:
        self.ws = models.Workspace(slug=f"chr-{self.tag}", name=f"chr-{self.tag}", disciplines_enabled=[DISCIPLINE])
        await self._add(self.ws)
        self.tournament = models.Tournament(
            workspace_id=self.ws.id,
            discipline=DISCIPLINE,
            name=f"chr {self.tag}",
            slug=f"chr-{self.tag}",
            status=enums.TournamentStatus.LIVE,
            start_date=T0,
            end_date=T0 + timedelta(days=1),
            pov_stream_delay_s=60,
        )
        rule = models.ScoringRule(
            workspace_id=self.ws.id, preset="wins", game_formula="win", end_formula="games >= best_of"
        )
        await self._add(self.tournament, rule)
        self.alpha = models.Team(tournament_id=self.tournament.id, name=f"Alpha {self.tag}", balancer_name="a")
        self.bravo = models.Team(tournament_id=self.tournament.id, name=f"Bravo {self.tag}", balancer_name="b")
        await self._add(self.alpha, self.bravo)

        self.users: dict[str, models.User] = {}
        for key, team, visible in (("ann", self.alpha, True), ("bob", self.bravo, True), ("vic", self.alpha, False)):
            user = models.User(name=f"{key}-{self.tag}", stream_visible=visible)
            await self._add(user)
            member = models.WorkspaceMember(workspace_id=self.ws.id, player_id=user.id)
            await self._add(member)
            await self._add(
                models.Player(
                    tournament_id=self.tournament.id,
                    team_id=team.id,
                    workspace_member_id=member.id,
                    name=key,
                    is_substitution=False,
                    is_newcomer=False,
                    is_newcomer_role=False,
                )
            )
            self.users[key] = user

        def encounter(name: str, started: datetime, ended: datetime | None) -> models.Encounter:
            return models.Encounter(
                workspace_id=self.ws.id,
                discipline=DISCIPLINE,
                tournament_id=self.tournament.id,
                scoring_rule_id=rule.id,
                name=name,
                slot_count=2,
                started_at=started,
                ended_at=ended,
            )

        # Logged: King's Row has a real log time; Ilios's time is the job's creation (the decoder's fallback) and
        # its log has no clock in the name, so it falls to the end of round 2's bans; Busan has no log time but a
        # UTC+3 host's clock in its file name, decided by round 3's bans.
        self.logged = encounter("Alpha vs Bravo", _at(10), _at(70))
        # No logs: one open series chapter, from the pre-game room's opening rather than the organizer's start.
        self.series = encounter("Bravo vs Alpha", _at(120), None)
        await self._add(self.logged, self.series)
        seats: dict[tuple[int, int], models.EncounterTeam] = {}
        for enc in (self.logged, self.series):
            for slot, team in enumerate((self.alpha, self.bravo), 1):
                seats[enc.id, slot] = models.EncounterTeam(
                    encounter_id=enc.id,
                    tournament_id=self.tournament.id,
                    slot=slot,
                    team_id=team.id,
                    name=team.name,
                )
        await self._add(*seats.values())

        maps = [
            models.CatalogEntity(
                discipline=DISCIPLINE, kind="map", slug=f"{name}-{self.tag}", name=f"{name} {self.tag}"
            )
            for name in ("kings", "ilios", "busan")
        ]
        job = models.IngestJob(
            workspace_id=self.ws.id,
            discipline=DISCIPLINE,
            source_kind="test",
            external_id=f"chr-{self.tag}",
            content_hash="0" * 64,
            raw_ref="test",
            status=IngestJobStatus.DONE,
            created_at=_at(40),
        )
        named_job = models.IngestJob(
            workspace_id=self.ws.id,
            discipline=DISCIPLINE,
            source_kind="test",
            external_id=f"chr-named-{self.tag}",
            content_hash="1" * 64,
            raw_ref="test",
            filename="Log-2026-10-25-21-00-00.txt",
            status=IngestJobStatus.DONE,
            created_at=_at(80),
        )
        await self._add(*maps, job, named_job)
        games = [models.EncounterGame(encounter_id=self.logged.id, position=position) for position in (1, 2, 3)]
        games[1].map_id = maps[1].id
        # A cancelled position is history: its round's bans below must not make it a chapter.
        cancelled = models.EncounterGame(
            encounter_id=self.logged.id, position=4, state=enums.EncounterGameState.CANCELLED
        )
        await self._add(*games, cancelled)
        matches = [
            models.StatsMatch(
                workspace_id=self.ws.id,
                discipline=DISCIPLINE,
                encounter_id=self.logged.id,
                encounter_game_id=game.id,
                ingest_job_id=ingest.id,
                map_entity_id=entity.id,
                played_at=played_at,
                duration_s=600.0,
            )
            for game, entity, ingest, played_at in zip(
                games, maps, (job, job, named_job), (_at(10), _at(40), None), strict=True
            )
        ]
        await self._add(*matches)
        self.match_ids = {"kings": matches[0].id, "busan": matches[2].id}
        # Only Busan's log has a clock, and only for its first round; King's Row keeps something else under the name.
        await self._add(
            models.StatsSegment(match_id=matches[0].id, segment=1, kind="round", attrs={"clock_s": "12:00"}),
            models.StatsSegment(match_id=matches[2].id, segment=1, kind="round", attrs={"clock_s": 66.4}),
            models.StatsSegment(match_id=matches[2].id, segment=2, kind="round"),
        )

        def event(enc: models.Encounter, action: str, minutes: float, **data: object) -> models.EncounterRoomEvent:
            return models.EncounterRoomEvent(
                encounter_id=enc.id, action=action, source="system", kind="map", data=data, created_at=_at(minutes)
            )

        await self._add(
            event(self.logged, "step_revealed", 45, step_index=3, round=2),
            event(self.logged, "step_auto_resolved", 44, step_index=2, round=2),
            event(self.logged, "step_revealed", 59, step_index=5, round=3),
            event(self.logged, "step_revealed", 100, step_index=7, round=4),
            event(self.logged, "acted", 150, step_index=3, round=2),  # not a reveal
            event(self.logged, "step_revealed", 200, step_index=0, round=None),  # a flat session: no round
        )
        await self._add(
            models.EncounterReadiness(
                encounter_id=self.series.id, encounter_team_id=seats[self.series.id, 1].id, created_at=_at(110)
            ),
            models.EncounterReadiness(
                encounter_id=self.series.id, encounter_team_id=seats[self.series.id, 2].id, created_at=_at(112)
            ),
            models.PickBanSession(
                encounter_id=self.series.id,
                kind=enums.PickBanKind.MAP,
                pool_json={},
                seed_source=enums.VetoSeedSource.BRACKET_SLOT,
                resolved_sequence_json=[],
                ruleset_json={},
                started_at=_at(115),
            ),
        )

    async def _record(self, key: str, stream_id: str, started: datetime, seen: datetime) -> None:
        await self.sessions.record_observed(
            self.session,
            [
                StreamSessionObservation(
                    tournament_id=self.tournament.id,
                    user_id=self.users[key].id,
                    channel=key,
                    broadcaster_id=f"b-{key}",
                    stream_id=f"{stream_id}-{self.tag}",
                    started_at=started,
                )
            ],
            seen_at=seen,
        )

    async def _official(self, vod_id: str | None, started: datetime, seen: datetime) -> None:
        await self._add(
            models.StreamSession(
                tournament_id=self.tournament.id,
                user_id=None,
                channel="owtmain",
                broadcaster_id="b-main",
                stream_id=f"main-{vod_id}-{self.tag}",
                started_at=started,
                last_seen_at=seen,
                vod_id=vod_id,
            )
        )

    async def _aired(
        self, enc: models.Encounter, start: datetime, end: datetime | None, broadcast: datetime | None = None
    ) -> None:
        await self._add(
            CastMatch(
                workspace_id=self.ws.id,
                tournament_id=enc.tournament_id,
                encounter_id=enc.id,
                started_at=start,
                ended_at=end,
                broadcast_started_at=broadcast,
            )
        )

    async def _moment(self, at: datetime, player: str | None = None, kills: int | None = None) -> None:
        await self._add(
            CastMoment(
                workspace_id=self.ws.id,
                encounter_id=self.logged.id,
                at=at,
                kind="kills" if player else "caster",
                player=player,
                kills=kills,
            )
        )

    async def _link(self, url: str, label: str | None = None, sort_order: int = 0) -> None:
        await self._add(
            models.TournamentLink(
                tournament_id=self.tournament.id, kind="stream", url=url, label=label, sort_order=sort_order
            )
        )

    async def _watch(self, enc: models.Encounter, *consenting: str) -> list:
        channels = [
            ParticipantChannel(player_id=self.users[key].id, login=key, provider_user_id=None, source="verified")
            for key in consenting
        ]
        with patch.object(
            stream_chronology_reader._targets,
            "participant_channels_bulk",
            AsyncMock(return_value={self.tournament.id: channels}),
        ):
            return (await reads.encounter_vods(self.session, {"encounter_id": str(enc.id)})).vods

    @staticmethod
    def _chapters(vod: object) -> list[tuple]:
        return [(c.kind, c.offset_s, c.map_position, c.player, c.kills) for c in vod.chapters]

    async def _ids(self) -> dict[str, int]:
        rows = await self.session.execute(
            sa.select(models.StreamSession.stream_id, models.StreamSession.id).where(
                models.StreamSession.tournament_id == self.tournament.id
            )
        )
        return {stream_id.removesuffix(f"-{self.tag}"): session_id for stream_id, session_id in rows.all()}

    async def test_sessions_resolve_and_read_back_as_chapters(self) -> None:
        await self._seed()
        await self._record("ann", "s-ann", T0, _at(60))
        await self._record("ann", "s-ann", T0, _at(180))  # the same broadcast seen again: one row, moved end
        await self._record("bob", "s-bob", _at(30), _at(180))
        await self._record("vic", "s-vic", T0, _at(180))
        await self._record("ann", "s-gone", _at(-300), _at(-200))
        await self._record("bob", "s-open", _at(30), _at(180))
        ids = await self._ids()
        self.assertEqual(len(ids), 5)

        now = datetime.now(UTC)
        pending = await self.sessions.list_unresolved(
            self.session, seen_since=_at(-600), checked_before=now - timedelta(minutes=10)
        )
        self.assertLessEqual({ids["s-ann"], ids["s-open"]}, {row.id for row in pending})
        await self.sessions.mark_vod_attempts(
            self.session,
            attempted=[ids[key] for key in ("s-ann", "s-bob", "s-vic", "s-gone", "s-open")],
            resolved={ids["s-ann"]: "900", ids["s-bob"]: "901", ids["s-vic"]: "902", ids["s-gone"]: "903"},
            checked_at=now,
        )
        await self.sessions.mark_rechecked(self.session, alive=[], gone=[ids["s-gone"]], checked_at=now)
        pending = await self.sessions.list_unresolved(
            self.session, seen_since=_at(-600), checked_before=now - timedelta(minutes=10)
        )
        self.assertFalse({ids["s-ann"], ids["s-open"]} & {row.id for row in pending})

        chronology = StreamChronologyRepository()
        # The room journal's rounds: the last reveal per round, a round-less (flat) reveal and a non-reveal ignored.
        self.assertEqual(
            sorted(await chronology.round_ends(self.session, [self.logged.id])),
            [(self.logged.id, 2, _at(45)), (self.logged.id, 3, _at(59)), (self.logged.id, 4, _at(100))],
        )
        self.assertEqual(
            await chronology.pregame_starts(self.session, [self.series.id]),
            [ChronologyPregameRow(self.series.id, _at(115), _at(112))],
        )

        consenting = AsyncMock(
            return_value={
                self.tournament.id: [
                    ParticipantChannel(
                        player_id=self.users[key].id, login=key, provider_user_id=None, source="verified"
                    )
                    for key in ("ann", "bob", "vic")
                ]
            }
        )
        with patch.object(stream_chronology_reader._targets, "participant_channels_bulk", consenting):
            tournament = await reads.tournament_vods(self.session, {"tournament_id": str(self.tournament.id)})
            first = await reads.encounter_vods(self.session, {"encounter_id": str(self.logged.id)})
            second = await reads.encounter_vods(self.session, {"encounter_id": str(self.series.id)})

        ann, bob = self.users["ann"], self.users["bob"]

        def player(user: models.User, team: models.Team) -> dict:
            return {"id": user.id, "name": user.name, "avatar_url": None, "team": {"id": team.id, "name": team.name}}

        def chapter(
            enc: models.Encounter, offset_s: int, *, position: int | None = None, name: str = "", clock: bool = False
        ) -> dict:
            return {
                "encounter_id": enc.id,
                "encounter_name": enc.name,
                "kind": "series" if position is None else "map",
                "map_position": position,
                "map_name": None if position is None else f"{name} {self.tag}",
                "player": None,
                "kills": None,
                "offset_s": offset_s,
                "match_id": self.match_ids.get(name),
                "rounds": [{"round": 1, "offset_s": offset_s}] if clock else [],
                "pause_s": None,
            }

        # Delay 60 s, so Ann's window opens at T0 - 1 min. King's Row by its log time (T0 + 10 min); Ilios at round
        # 2's last reveal (T0 + 45), named by its game; Busan's 21:00 on a UTC+3 host is T0 + 60, a minute after
        # round 3's bans, and its play began 17 s of loading and 66 s of its log later; the series at the room's
        # opening (T0 + 115), not the organizer's T0 + 120.
        logged = [
            chapter(self.logged, 660, position=1, name="kings"),
            chapter(self.logged, 2760, position=2, name="ilios"),
            chapter(self.logged, 3743, position=3, name="busan", clock=True),
        ]
        ann_vod = {
            "vod_id": "900",
            "url": "https://www.twitch.tv/videos/900",
            "channel": "ann",
            "started_at": T0,
            "ended_at": _at(180),
            "player": player(ann, self.alpha),
            "chapters": [*logged, chapter(self.series, 6960)],
        }
        # Bob's window opens at T0 + 29 min, after King's Row ended.
        bob_logged = [
            chapter(self.logged, 960, position=2, name="ilios"),
            chapter(self.logged, 1943, position=3, name="busan", clock=True),
        ]
        bob_vod = {
            "vod_id": "901",
            "url": "https://www.twitch.tv/videos/901",
            "channel": "bob",
            "started_at": _at(30),
            "ended_at": _at(180),
            "player": player(bob, self.bravo),
            "chapters": [*bob_logged, chapter(self.series, 5160)],
        }
        # Vic is vetoed, the gone VOD is hidden, the unresolved broadcast has no VOD; the cancelled position 4 is
        # no chapter despite its round. Newest first.
        self.assertEqual(tournament.model_dump(), {"vods": [bob_vod, ann_vod]})
        # By team name: Alpha before Bravo.
        self.assertEqual(
            first.model_dump(),
            {"vods": [{**ann_vod, "chapters": logged}, {**bob_vod, "chapters": bob_logged}]},
        )
        self.assertEqual(
            second.model_dump(),
            {
                "vods": [
                    {**ann_vod, "chapters": [chapter(self.series, 6960)]},
                    {**bob_vod, "chapters": [chapter(self.series, 5160)]},
                ]
            },
        )

    async def test_the_tick_records_the_official_channel_once_and_keeps_it_out_of_the_povs(self) -> None:
        await self._seed()
        ann, bob = self.users["ann"], self.users["bob"]
        channels = [
            ParticipantChannel(player_id=user.id, login=login, provider_user_id=None, source="self_declared")
            for user, login in ((ann, "ann"), (bob, "bob"))
        ]
        targets = AsyncMock()
        targets.active_tournaments.return_value = [TournamentPollTarget(self.tournament.id, self.ws.id, False)]
        targets.participant_channels_bulk.return_value = {self.tournament.id: channels}
        state = AsyncMock()
        state.read_live.return_value = {}
        logins = ("ann", "bob", "owtmain")
        streams = {login: f"{login}-{self.tag}"[:32] for login in logins}
        live = helix.HelixBatchResult(
            snapshots=[
                helix.StreamSnapshot(
                    channel=login,
                    user_id=f"b-{login}-{self.tag}",
                    url=f"https://twitch.tv/{login}",
                    title=None,
                    game_name=None,
                    viewer_count=1,
                    thumbnail_url=None,
                    started_at=T0.isoformat(),
                    stream_id=streams[login],
                )
                for login in logins
            ],
            polled_logins=frozenset(logins),
        )
        archives = helix.HelixVideosResult(
            videos=[
                helix.HelixVideo(f"v-{login}", stream_id, f"b-{login}-{self.tag}")
                for login, stream_id in streams.items()
            ],
            polled=frozenset(f"b-{login}-{self.tag}" for login in logins),
        )

        async def tick(*links: str) -> dict[str, int | None]:
            targets.official_stream_links_bulk.return_value = {
                self.tournament.id: [models.TournamentLink(url=url) for url in links]
            }
            with patch.object(poller, "emit", AsyncMock()):
                await poller.run_poll_tick(
                    self.session,
                    AsyncMock(),
                    StreamCollectionConfig(enabled=True),
                    fetch=AsyncMock(return_value=live),
                    fetch_archives=AsyncMock(return_value=archives),
                    fetch_videos=AsyncMock(return_value=helix.HelixVideosResult(videos=[])),
                    targets=targets,
                    state=state,
                )
            row = models.StreamSession
            found = await self.session.execute(
                sa.select(row.channel, row.user_id).where(row.tournament_id == self.tournament.id).order_by(row.id)
            )
            rows = [tuple(values) for values in found.all()]
            self.assertEqual(len(rows), len(dict(rows)))
            return dict(rows)

        self.assertEqual(await tick("https://twitch.tv/owtmain"), {"ann": ann.id, "bob": bob.id, "owtmain": None})
        # Bob casts from his own channel: the organizer adds it while he is live, and it stays one broadcast.
        self.assertEqual(
            await tick("https://twitch.tv/owtmain", "https://twitch.tv/bob"),
            {"ann": ann.id, "bob": None, "owtmain": None},
        )

        with patch.object(
            stream_chronology_reader._targets,
            "participant_channels_bulk",
            AsyncMock(return_value={self.tournament.id: channels}),
        ):
            povs = await reads.tournament_vods(self.session, {"tournament_id": str(self.tournament.id)})
        self.assertEqual([vod.vod_id for vod in povs.vods], ["v-ann"])
        # One match page: the two official recordings first, without a player, then Ann's POV.
        vods = await self._watch(self.logged, "ann", "bob")
        self.assertEqual(
            [(vod.vod_id, vod.player and vod.player.id) for vod in vods],
            [("v-bob", None), ("v-owtmain", None), ("v-ann", ann.id)],
        )

    async def test_a_match_shown_twice_has_the_chapters_the_viewer_saw(self) -> None:
        await self._seed()
        await self._official("700", T0, _at(180))
        # King's Row (10-20) was running when the caster switched to the match; Ilios (45) was played off air.
        await self._aired(self.logged, _at(12), _at(30))
        await self._aired(self.logged, _at(50), _at(65))
        await self._moment(_at(-1))
        await self._moment(_at(15), "CryZz", 3)
        # Off air: the caster's own, a streak that was long over, and one that was still running at the switch.
        await self._moment(_at(40))
        await self._moment(_at(49.7), "CryZz", 3)
        await self._moment(_at(49.9), "CryZz", 5)
        await self._moment(_at(62))
        await self._moment(_at(181), "CryZz", 4)

        (vod,) = await self._watch(self.logged)

        self.assertEqual((vod.vod_id, vod.player), ("700", None))
        # The tournament's 60 s POV delay is not the caster's: no offset carries it.
        self.assertEqual(
            self._chapters(vod),
            [
                ("air", 720, None, None, None),
                ("map", 720, 1, None, None),
                ("moment", 900, None, "CryZz", 3),
                ("air", 3000, None, None, None),
                ("moment", 3000, None, "CryZz", 5),
                ("map", BUSAN, 3, None, None),
                ("moment", 3720, None, None, None),
            ],
        )
        # Played while the channel was live, but the caster showed the other match.
        self.assertEqual(await self._watch(self.series), [])

    async def test_a_match_on_air_before_and_after_the_recording(self) -> None:
        await self._seed()
        await self._official("700", _at(15), _at(40))
        await self._official("701", _at(80), _at(100))
        await self._aired(self.logged, _at(5), _at(60))

        (vod,) = await self._watch(self.logged)

        self.assertEqual(vod.vod_id, "700")
        self.assertEqual(self._chapters(vod), [("air", 0, None, None, None), ("map", 0, 1, None, None)])

    async def test_a_match_nobody_took_off_air_does_not_claim_the_next_day(self) -> None:
        await self._seed()
        await self._official("700", T0, _at(180))
        hour = 60
        await self._aired(self.series, _at(-8 * hour), _at(-7 * hour))
        await self._aired(self.logged, _at(-7 * hour), _at(200))
        await self._aired(self.series, _at(-7 * hour), None)
        # No scenes ran today, so the recording shows whatever was played.
        maps = [("map", 600, 1, None, None), ("map", 2700, 2, None, None), ("map", BUSAN, 3, None, None)]
        (logged,), (series,) = await self._watch(self.logged), await self._watch(self.series)
        self.assertEqual(self._chapters(logged), maps)
        self.assertEqual([chapter.kind for chapter in series.chapters], ["series"])

        # Six hours of this stretch end 50 minutes into the recording, before the third map.
        await self._aired(self.logged, _at(50 - 6 * hour), _at(200))
        (logged,) = await self._watch(self.logged)
        self.assertEqual(self._chapters(logged), [("air", 0, None, None, None), *maps[:2]])

    async def test_a_broadcast_without_scenes_shows_what_was_played_while_it_was_live(self) -> None:
        await self._seed()
        await self._official("700", T0, _at(180))
        await self._official("701", _at(300), _at(400))
        # Another tournament's final, never taken off air: these recordings are still without our scenes.
        other = models.Tournament(
            workspace_id=self.ws.id,
            discipline=DISCIPLINE,
            name=f"old {self.tag}",
            slug=f"old-{self.tag}",
            status=enums.TournamentStatus.COMPLETED,
            start_date=T0 - timedelta(days=7),
            end_date=T0 - timedelta(days=6),
        )
        await self._add(other)
        final = models.Encounter(
            workspace_id=self.ws.id,
            discipline=DISCIPLINE,
            tournament_id=other.id,
            scoring_rule_id=self.logged.scoring_rule_id,
            name="Old final",
            slot_count=2,
        )
        await self._add(final)
        await self._aired(final, _at(-10000), None)

        (logged,) = await self._watch(self.logged)
        (series,) = await self._watch(self.series)

        self.assertEqual(
            self._chapters(logged),
            [("map", 600, 1, None, None), ("map", 2700, 2, None, None), ("map", BUSAN, 3, None, None)],
        )
        self.assertEqual(self._chapters(series), [("series", 6900, None, None, None)])

    async def test_a_platform_nobody_polls_tells_the_times_once_obs_told_its_start(self) -> None:
        await self._seed()
        await self._link("https://twitch.tv/owtmain")
        await self._official(None, T0, _at(180))
        await self._aired(self.logged, _at(5), _at(30), T0)
        await self._aired(self.logged, _at(50), _at(65), T0)
        await self._moment(_at(15), "CryZz", 3)
        # Twitch has not published the recording yet, and there is no other platform to send anyone to.
        self.assertEqual(await self._watch(self.logged), [])

        await self._link("https://www.youtube.com/@owt", "OWT", 1)
        (vod,) = await self._watch(self.logged)

        self.assertEqual(
            (vod.vod_id, vod.url, vod.channel, vod.started_at, vod.ended_at, vod.player),
            (None, "https://www.youtube.com/@owt", "OWT", T0, _at(65), None),
        )
        self.assertEqual(
            self._chapters(vod),
            [
                ("air", 300, None, None, None),
                ("map", 600, 1, None, None),
                ("moment", 900, None, "CryZz", 3),
                ("air", 3000, None, None, None),
                ("map", BUSAN, 3, None, None),
            ],
        )

    async def test_youtube_without_a_known_start_has_no_times_to_tell(self) -> None:
        await self._seed()
        await self._link("https://www.youtube.com/@owt")
        await self._aired(self.logged, _at(5), _at(30))

        self.assertEqual(await self._watch(self.logged), [])

    async def test_a_hidden_tournaments_recording_is_404(self) -> None:
        await self._seed()
        await self._official("700", T0, _at(180))
        await self._aired(self.logged, _at(5), _at(30))
        self.tournament.is_hidden = True
        await self.session.flush()

        with self.assertRaises(BaseAPIException) as caught:
            await self._watch(self.logged)
        self.assertEqual(caught.exception.status_code, 404)

    async def test_swiss_participant_is_found_through_their_seat_membership(self) -> None:
        # individual_swiss writes no tournament.player / tournament.team rows: the encounter seats' members are
        # the only link from the streamer to the match. A playoff export later creates Player rows for the
        # qualified subset only, which must not hide the rest of the Swiss pool.
        ws = models.Workspace(slug=f"sw-{self.tag}", name=f"sw-{self.tag}", disciplines_enabled=[DISCIPLINE])
        await self._add(ws)
        tournament = models.Tournament(
            workspace_id=ws.id,
            discipline=DISCIPLINE,
            name=f"sw {self.tag}",
            slug=f"sw-{self.tag}",
            status=enums.TournamentStatus.LIVE,
            start_date=T0,
            end_date=T0 + timedelta(days=1),
        )
        rule = models.ScoringRule(workspace_id=ws.id, preset="wins", game_formula="win", end_formula="games >= best_of")
        await self._add(tournament, rule)
        users = [models.User(name=f"{key}-{self.tag}", stream_visible=True) for key in ("sam", "tim")]
        await self._add(*users)
        members = [models.WorkspaceMember(workspace_id=ws.id, player_id=user.id) for user in users]
        await self._add(*members)
        stage = models.Stage(
            tournament_id=tournament.id,
            scoring_rule_id=rule.id,
            name="Swiss",
            stage_type=enums.StageType.INDIVIDUAL_SWISS,
            order=0,
            max_rounds=1,
        )
        playoff_team = models.Team(tournament_id=tournament.id, name=f"Playoff {self.tag}", balancer_name="p")
        await self._add(stage, playoff_team)
        await self._add(
            *(
                models.PlayerStanding(
                    tournament_id=tournament.id,
                    stage_id=stage.id,
                    workspace_member_id=member.id,
                    display_name=user.name,
                    role="damage",
                    start_rank=2000,
                    rank=2000,
                )
                for member, user in zip(members, users, strict=True)
            ),
            # Tim qualified: he has a roster row now, Sam does not.
            models.Player(
                tournament_id=tournament.id,
                team_id=playoff_team.id,
                workspace_member_id=members[1].id,
                name="tim",
                is_substitution=False,
                is_newcomer=False,
                is_newcomer_role=False,
            ),
        )
        encounter = models.Encounter(
            workspace_id=ws.id,
            discipline=DISCIPLINE,
            tournament_id=tournament.id,
            scoring_rule_id=rule.id,
            name="Swiss round 1",
            slot_count=2,
            started_at=_at(10),
        )
        await self._add(encounter)
        seats = [
            models.EncounterTeam(
                encounter_id=encounter.id, tournament_id=tournament.id, slot=slot, name=user.name, active=True
            )
            for slot, user in enumerate(users, 1)
        ]
        await self._add(*seats)
        await self._add(
            *(
                models.EncounterTeamMember(
                    encounter_id=encounter.id,
                    encounter_team_id=seat.id,
                    active=True,
                    workspace_member_id=member.id,
                    display_name_snapshot=user.name,
                )
                for seat, member, user in zip(seats, members, users, strict=True)
            )
        )
        sam = users[0]
        await self.sessions.record_observed(
            self.session,
            [
                StreamSessionObservation(
                    tournament_id=tournament.id,
                    user_id=sam.id,
                    channel="sam",
                    broadcaster_id="b-sam",
                    stream_id=f"s-sam-{self.tag}",
                    started_at=T0,
                )
            ],
            seen_at=_at(60),
        )
        (pending,) = await self.sessions.list_unresolved(
            self.session, seen_since=_at(-600), checked_before=datetime.now(UTC) + timedelta(minutes=1)
        )
        await self.sessions.mark_vod_attempts(
            self.session, attempted=[pending.id], resolved={pending.id: "950"}, checked_at=datetime.now(UTC)
        )
        consenting = AsyncMock(
            return_value={
                tournament.id: [
                    ParticipantChannel(player_id=sam.id, login="sam", provider_user_id=None, source="verified")
                ]
            }
        )
        with patch.object(stream_chronology_reader._targets, "participant_channels_bulk", consenting):
            read = await reads.encounter_vods(self.session, {"encounter_id": str(encounter.id)})

        (vod,) = read.vods
        self.assertEqual((vod.vod_id, vod.player.id, vod.player.team), ("950", sam.id, None))
        self.assertEqual([(c.encounter_id, c.kind) for c in vod.chapters], [(encounter.id, "series")])
