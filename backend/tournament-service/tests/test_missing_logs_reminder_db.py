"""``encounter.logs_missing`` on the real Postgres: which captains are asked for which logs, when, and that it is once."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.services.encounter.participants import active_teams, place_team, vacate_slot
from shared.services.encounter.result import lock_encounter, reopen
from src.services.encounter import room_control
from src.services.encounter.captain import ReportResultIn, captain_service
from tests._reminder_case import NOW, ReminderCase, minutes

MAPS = ("Ilios", "Busan", "Oasis")
Waiting = models.IngestJobStatus


class MissingLogsTests(ReminderCase):
    kind = "encounter.logs_missing"

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        async with self.Session() as s:
            maps = [
                models.CatalogEntity(
                    discipline="overwatch", kind="map", slug=f"{self.tag}-{name}", name=f"{name} {self.tag}"
                )
                for name in MAPS
            ]
            s.add_all(maps)
            await s.flush()
            self.maps = [row.id for row in maps]
            self.map_names = [row.name for row in maps]
            for team_id, player_id in zip(self.teams, self.players, strict=True):
                await s.execute(sa.update(models.Team).where(models.Team.id == team_id).values(captain_id=player_id))
            # ``p2`` plays for ``t0`` too, and is not its captain.
            await s.execute(
                sa.update(models.Player)
                .where(models.Player.workspace_member_id == self.members[2])
                .values(team_id=self.teams[0])
            )
            await s.commit()

    async def asyncTearDown(self) -> None:
        await self.change(
            sa.delete(models.Encounter).where(models.Encounter.tournament_id == self.tournament_id),
            sa.delete(models.CatalogEntity).where(models.CatalogEntity.id.in_(self.maps)),
        )
        await super().asyncTearDown()

    async def finished(
        self,
        maps: Sequence[int] = (),
        score: tuple[int, int] = (2, 0),
        *,
        source: enums.EncounterResultSource = enums.EncounterResultSource.GAMES,
        at: datetime = NOW,
        **columns: object,
    ) -> int:
        """``t0`` against ``t1``, over ``at`` with ``score``; ``maps`` are the recorded games' indexes in ``MAPS``."""
        encounter_id = await self.encounter(0, 1, **{"created_at": at - timedelta(days=1), "best_of": 3, **columns})
        async with self.Session() as s:
            s.add_all(
                models.EncounterGame(
                    encounter_id=encounter_id,
                    position=position,
                    map_id=self.maps[index],
                    state=enums.EncounterGameState.CONFIRMED,
                    result_source=enums.EncounterGameResultSource.CAPTAIN_AGREEMENT,
                    confirmed_at=at,
                )
                for position, index in enumerate(maps, 1)
            )
            for slot, wins in enumerate(score, 1):
                seat = models.EncounterTeam
                await s.execute(
                    sa.update(seat).where(seat.encounter_id == encounter_id, seat.slot == slot).values(score=wins)
                )
            await s.commit()
        await self.confirm(encounter_id, at, source=source)
        return encounter_id

    async def confirm(self, encounter_id: int, at: datetime, *, version: int = 1, **values: object) -> None:
        """What a confirmation leaves behind: the encounter's columns and its line in the result journal."""
        confirmed = enums.EncounterResultStatus.CONFIRMED
        await self.set_encounter(
            encounter_id,
            status=enums.EncounterStatus.COMPLETED,
            result_status=confirmed,
            result_source=values.pop("source", enums.EncounterResultSource.ADMIN),
            result_version=version,
            confirmed_at=at,
        )
        await self.change(
            sa.insert(models.EncounterResultAudit).values(
                encounter_id=encounter_id,
                result_version=version,
                snapshot_scope="encounter",
                action=enums.EncounterResultAuditAction.CONFIRM,
                to_result_status=confirmed,
                after=[],
                source="admin",
                created_at=at,
            )
        )

    async def parsed(self, encounter_id: int, map_index: int, *, bound: bool = True) -> None:
        game = models.EncounterGame
        async with self.Session() as s:
            game_id = await s.scalar(
                sa.select(game.id).where(game.encounter_id == encounter_id, game.map_id == self.maps[map_index])
            )
            s.add(
                models.StatsMatch(
                    workspace_id=self.workspace_id,
                    discipline="overwatch",
                    encounter_id=encounter_id,
                    encounter_game_id=game_id if bound else None,
                    map_entity_id=self.maps[map_index],
                )
            )
            await s.commit()

    async def job(self, status: Waiting, uploader: int | None = None, *, at: datetime = NOW, **columns: object) -> int:
        """A log posted to the channel by ``p<uploader>``."""
        async with self.Session() as s:
            job = models.IngestJob(
                workspace_id=self.workspace_id,
                discipline="overwatch",
                source_kind="discord",
                content_hash="0" * 64,
                raw_ref=f"logs/{self.tag}",
                status=status,
                uploader_user_id=None if uploader is None else self.players[uploader],
                hint_tournament_id=self.tournament_id,
                created_at=at,
                **columns,
            )
            s.add(job)
            await s.commit()
            return job.id

    async def start_over(self) -> None:
        await self.change(
            sa.delete(models.IngestJob).where(models.IngestJob.workspace_id == self.workspace_id),
            sa.delete(models.Encounter).where(models.Encounter.tournament_id == self.tournament_id),
        )
        async with self.Session() as s:
            await self._forget(s)
            await s.commit()

    async def test_both_captains_are_asked_once_ten_minutes_after_the_end(self) -> None:
        await self.change(
            sa.insert(models.TournamentDiscordChannel).values(
                tournament_id=self.tournament_id, channel_id=9_007_199_254_740_993 + self.tournament_id, is_active=True
            )
        )
        encounter_id = await self.finished([0, 1, 2], (2, 1))
        await self.parsed(encounter_id, 1)
        await self.tick(NOW + timedelta(minutes=9, seconds=59))
        self.assertEqual([], await self.told(self.kind))
        for later in (10, 11, 60):
            await self.tick(NOW + minutes(later))
        sent = await self.sent(self.kind)
        self.assertEqual(["p0", "p1"], sorted(account for account, _payload in sent))
        self.assertEqual(
            {
                "encounter_id": encounter_id,
                "tournament_id": self.tournament_id,
                "tournament_name": sent[0][1]["tournament_name"],
                "team_names": ["t0", "t1"],
                "missing": 2,
                "maps": [self.map_names[0], self.map_names[2]],
                "log_channel_id": str(9_007_199_254_740_993 + self.tournament_id),
            },
            sent[0][1],
        )

        await self.confirm(encounter_id, NOW + minutes(70), version=2)
        await self.tick(NOW + minutes(80))
        self.assertEqual(2, len(await self.told(self.kind)))

    async def test_replicas_at_once_write_one_message_each(self) -> None:
        await self.finished([0, 1])
        await asyncio.gather(*(self.tick(NOW + minutes(10)) for _ in range(3)))
        self.assertEqual(["p0", "p1"], await self.told(self.kind))

    async def test_nobody_is_asked_when_every_map_has_its_statistics(self) -> None:
        encounter_id = await self.finished([0, 1])
        await self.parsed(encounter_id, 0)
        # Statistics that lost their game are still the match's.
        await self.parsed(encounter_id, 1, bound=False)
        whole = await self.finished(source=enums.EncounterResultSource.SERIES_CLAIM)
        await self.parsed(whole, 0, bound=False)
        await self.parsed(whole, 1, bound=False)
        await self.tick(NOW + minutes(10))
        self.assertEqual([], await self.told(self.kind))

    async def test_a_series_entered_as_a_whole_is_asked_for_by_number(self) -> None:
        for maps, parsed, expected in (([], [], (3, [])), ([0], [], (3, [0])), ([0], [0], (2, []))):
            with self.subTest(maps=maps, parsed=parsed):
                encounter_id = await self.finished(maps, (2, 1), source=enums.EncounterResultSource.SERIES_CLAIM)
                for index in parsed:
                    await self.parsed(encounter_id, index)
                await self.tick(NOW + minutes(10))
                payload = (await self.sent(self.kind))[0][1]
                missing, names = expected
                self.assertEqual((missing, [self.map_names[i] for i in names]), (payload["missing"], payload["maps"]))
                self.assertNotIn("log_channel_id", payload)
                await self.start_over()

    async def report(self, encounter_id: int, slot: int, score: tuple[int, int], games_played: int) -> None:
        """The captain of ``slot`` files the series through the real writer."""
        async with self.Session() as s:
            seats = await active_teams(s, encounter_id)
            encounter = await s.get_one(models.Encounter, encounter_id)
            await captain_service.submit_team_report(
                s,
                encounter_id,
                encounter_team_id=seats[slot - 1].id,
                reporter_user_id=self.players[slot - 1],
                games_played=games_played,
                results=[
                    ReportResultIn(encounter_team_id=seat.id, score=wins, wins=wins)
                    for seat, wins in zip(seats, score, strict=True)
                ],
                basis_version=encounter.result_version,
                closeness=5,
            )

    async def allow_draws(self) -> None:
        stage = models.Stage
        await self.change(sa.update(stage).where(stage.id == self.stage_id).values(stage_type=enums.StageType.SWISS))

    async def test_the_number_of_maps_is_the_one_the_captains_agreed_on(self) -> None:
        """Draws included; a report filed once the result stands may name another number and changes nothing."""
        await self.allow_draws()
        for score, agreed, late in (((1, 1), 3, 2), ((2, 0), 2, 3)):
            with self.subTest(score=score, agreed=agreed):
                encounter_id = await self.encounter(0, 1, best_of=3, created_at=datetime.now(UTC) - timedelta(days=1))
                await self.report(encounter_id, 1, score, agreed)
                await self.report(encounter_id, 2, score, agreed)
                await self.report(encounter_id, 1, score, late)
                await self.tick(datetime.now(UTC) + minutes(11))
                self.assertEqual([agreed] * 2, [payload["missing"] for _who, payload in await self.sent(self.kind)])
                await self.start_over()

    async def test_an_adopted_report_says_how_many_maps_were_played(self) -> None:
        await self.allow_draws()
        encounter_id = await self.encounter(0, 1, best_of=3, created_at=datetime.now(UTC) - timedelta(days=1))
        await self.report(encounter_id, 1, (1, 1), 3)
        await self.report(encounter_id, 2, (0, 2), 2)
        async with self.Session() as s:
            seats = await active_teams(s, encounter_id)
            await captain_service.set_encounter_result(
                s,
                encounter_id,
                results=[],
                reason="the replays say so",
                actor_user_id=None,
                adopt_report_team_id=seats[0].id,
            )
        await self.tick(datetime.now(UTC) + minutes(11))
        self.assertEqual([3, 3], [payload["missing"] for _who, payload in await self.sent(self.kind)])

    async def test_statistics_on_a_cancelled_unnamed_position_cover_a_map(self) -> None:
        """A series reported whole keeps such a position for every map nobody entered, and logs bind to it."""
        encounter_id = await self.finished([0], (2, 1), source=enums.EncounterResultSource.SERIES_CLAIM)
        async with self.Session() as s:
            position = models.EncounterGame(
                encounter_id=encounter_id, position=2, state=enums.EncounterGameState.CANCELLED
            )
            s.add(position)
            await s.flush()
            s.add(
                models.StatsMatch(
                    workspace_id=self.workspace_id,
                    discipline="overwatch",
                    encounter_id=encounter_id,
                    encounter_game_id=position.id,
                    map_entity_id=self.maps[1],
                )
            )
            await s.commit()
        await self.tick(NOW + minutes(10))
        payload = (await self.sent(self.kind))[0][1]
        self.assertEqual((2, [self.map_names[0]]), (payload["missing"], payload["maps"]))

    async def test_maps_of_a_replaced_team_count_for_nobody(self) -> None:
        """``t1`` played the first map before ``t3`` took its seat: that map and its log are not of this match."""
        encounter_id = await self.finished([0, 1, 2])
        async with self.Session() as s:
            encounter = await s.get_one(models.Encounter, encounter_id)
            before = await active_teams(s, encounter_id)
            game = models.EncounterGame
            first, *_rest = (
                await s.scalars(sa.select(game.id).where(game.encounter_id == encounter_id).order_by(game.position))
            ).all()
            line = models.EncounterGameTeam
            s.add_all(line(game_id=first, encounter_id=encounter_id, encounter_team_id=seat.id) for seat in before)
            match = models.StatsMatch(
                workspace_id=self.workspace_id,
                discipline="overwatch",
                encounter_id=encounter_id,
                map_entity_id=self.maps[1],
            )
            s.add(match)
            await s.flush()
            s.add_all(
                models.StatsMatchTeam(
                    match_id=match.id, encounter_id=encounter_id, encounter_team_id=seat.id, source_position=seat.slot
                )
                for seat in before
            )
            await s.flush()
            await vacate_slot(s, encounter, slot=2)
            await place_team(s, encounter, slot=2, team_id=self.teams[3], name="t3", seed=None, members=())
            seat = models.EncounterTeam
            await s.execute(sa.update(seat).where(seat.encounter_id == encounter_id, seat.slot == 2).values(score=0))
            await s.commit()
        await self.tick(NOW + minutes(10))
        sent = await self.sent(self.kind)
        self.assertEqual(["p0", "p3"], sorted(account for account, _payload in sent))
        self.assertEqual((2, self.map_names[1:]), (sent[0][1]["missing"], sent[0][1]["maps"]))

    async def test_a_series_played_after_its_technical_loss_was_reopened_is_asked_for(self) -> None:
        """Through the real writers: the event and the journal must agree on which result is the technical one."""
        encounter_id = await self.encounter(0, 1, best_of=3, created_at=datetime.now(UTC) - timedelta(days=1))
        async with self.Session() as s:
            seats = await active_teams(s, encounter_id)
            await room_control.technical_loss(
                s,
                await s.get_one(models.Encounter, encounter_id),
                loser_team_id=seats[1].id,
                results=None,
                reason="walkover",
                actor_auth_user_id=None,
                actor_player_id=None,
            )
        await self.tick(datetime.now(UTC) + minutes(11))
        self.assertEqual([], await self.told(self.kind))

        async with self.Session() as s:
            await reopen(s, await lock_encounter(s, encounter_id), actor_user_id=None, reason="they came after all")
            await s.commit()
        await self.confirm(encounter_id, datetime.now(UTC), version=3)
        await self.tick(datetime.now(UTC) + minutes(11))
        self.assertEqual([2, 2], [payload["missing"] for _who, payload in await self.sent(self.kind)])

    async def test_a_log_that_waits_for_its_match_is_not_asked_for(self) -> None:
        cases = {
            "a teammate's": (Waiting.AWAITING_LINK, 2),
            "just sent": (Waiting.PENDING, 1),
            "being read": (Waiting.PROCESSING, 0),
            "nobody knows whose": (Waiting.AWAITING_LINK, None),
        }
        for name, (status, uploader) in cases.items():
            with self.subTest(name):
                await self.finished([0, 1])
                job_id = await self.job(status, uploader)
                await self.tick(NOW + minutes(10))
                self.assertEqual([], await self.told(self.kind))
                # It turned out to be unreadable: the file is still missing.
                await self.change(
                    sa.update(models.IngestJob).where(models.IngestJob.id == job_id).values(status=Waiting.FAILED)
                )
                await self.tick(NOW + minutes(11))
                self.assertEqual(["p0", "p1"], await self.told(self.kind))
                await self.start_over()

    async def test_a_waiting_log_of_another_match_silences_nobody(self) -> None:
        async def of_another_team(encounter_id: int) -> None:
            await self.job(Waiting.AWAITING_LINK, 3)

        async def filed_elsewhere(encounter_id: int) -> None:
            await self.job(Waiting.AWAITING_LINK, 0, hint_encounter_id=await self.encounter(0, 3))

        async def of_an_earlier_day(encounter_id: int) -> None:
            await self.job(Waiting.AWAITING_LINK, at=NOW - timedelta(hours=4))

        for send in (of_another_team, filed_elsewhere, of_an_earlier_day):
            with self.subTest(send.__name__):
                await send(await self.finished([0, 1]))
                await self.tick(NOW + minutes(10))
                self.assertEqual(["p0", "p1"], await self.told(self.kind))
                await self.start_over()

    async def test_only_played_maps_are_asked_for_after_a_technical_result(self) -> None:
        async def technical_loss(encounter_id: int) -> None:
            await self.change(
                sa.insert(models.EncounterRoomEvent).values(
                    encounter_id=encounter_id, action="technical_loss", source="admin"
                )
            )

        admin = enums.EncounterResultSource.ADMIN
        await technical_loss(await self.finished(source=admin))
        # The organizer's shorthand for a team that did not come.
        await self.finished(score=(1, 0), source=admin)
        await self.finished(score=(0, 0), source=admin)
        await self.tick(NOW + minutes(10))
        self.assertEqual([], await self.told(self.kind))

        await technical_loss(await self.finished([1], source=admin))
        await self.tick(NOW + minutes(10))
        payloads = [payload for _account, payload in await self.sent(self.kind)]
        self.assertEqual([(1, [self.map_names[1]])] * 2, [(p["missing"], p["maps"]) for p in payloads])

    async def test_a_match_that_ended_long_ago_is_left_alone(self) -> None:
        old = NOW - timedelta(hours=5)
        await self.finished([0, 1], at=old)
        # Corrected just now; confirmed late with the hour it really ended.
        corrected = await self.finished([0, 1], at=old)
        await self.confirm(corrected, NOW, version=2)
        await self.finished([0, 1], ended_at=old)
        # An imported bracket: the match and its result arrive in one transaction.
        await self.finished([0, 1], created_at=NOW)
        await self.tick(NOW + minutes(10))
        self.assertEqual([], await self.told(self.kind))

        # An old bracket whose results are typed in, or synced, today.
        await self.set_tournament(start_date=NOW - timedelta(days=31), end_date=NOW - timedelta(days=30))
        await self.finished([0, 1])
        await self.tick(NOW + minutes(10))
        self.assertEqual([], await self.told(self.kind))

    async def test_a_reopened_match_gets_its_ten_minutes_again(self) -> None:
        encounter_id = await self.finished([0, 1])
        await self.confirm(encounter_id, NOW + minutes(9), version=2)
        await self.tick(NOW + minutes(12))
        self.assertEqual([], await self.told(self.kind))
        await self.tick(NOW + minutes(19))
        self.assertEqual(["p0", "p1"], await self.told(self.kind))

    async def test_only_public_tournaments_of_a_game_with_uploaded_logs(self) -> None:
        encounter_id = await self.finished([0, 1])
        stage = models.Stage.id == self.stage_id
        for hide, show in (
            (self.set_tournament(is_hidden=True), self.set_tournament(is_hidden=False)),
            (self.set_workspace(is_hidden=True), self.set_workspace(is_hidden=False)),
            (
                self.change(sa.update(models.Stage).where(stage).values(is_published=False)),
                self.change(sa.update(models.Stage).where(stage).values(is_published=True)),
            ),
            (
                self.change(
                    sa.insert(models.ScrimRoom).values(
                        token=self.tag,
                        label="scrim",
                        workspace_id=self.workspace_id,
                        tournament_id=self.tournament_id,
                        stage_id=self.stage_id,
                        encounter_id=encounter_id,
                        created_by_auth_user_id=self.accounts["p0"],
                    )
                ),
                self.change(sa.delete(models.ScrimRoom).where(models.ScrimRoom.token == self.tag)),
            ),
        ):
            await hide
            await self.tick(NOW + minutes(10))
            self.assertEqual([], await self.told(self.kind))
            await show
        await self.tick(NOW + minutes(10))
        self.assertEqual(["p0", "p1"], await self.told(self.kind))

    async def test_a_game_whose_matches_are_fetched_asks_for_nothing(self) -> None:
        await self.set_tournament(discipline="deadlock")
        await self.finished([0, 1])
        await self.tick(NOW + minutes(10))
        self.assertEqual([], await self.told(self.kind))

    async def test_a_captain_who_left_the_tournament_is_not_asked(self) -> None:
        await self.register(0, status="withdrawn")
        await self.finished([0, 1])
        await self.tick(NOW + minutes(10))
        self.assertEqual(["p1"], await self.told(self.kind))
