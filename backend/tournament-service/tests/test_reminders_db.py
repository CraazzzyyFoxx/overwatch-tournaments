"""The reminders to players on the real Postgres: when they go, to whom, and that they go once."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.domain.encounter_scoring import WINS_END_FORMULA
from shared.services import notifications
from shared.services.notification_dms import dm_skips
from src.services.notifications import reminders
from src.services.notifications.lifecycle import lifecycle_notifier
from tests._reminder_case import NOW, ReminderCase, minutes


def at(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


class TournamentTomorrowTests(ReminderCase):
    kind = "tournament.tomorrow"

    async def test_the_evening_before_from_seven_to_midnight(self) -> None:
        await self.set_tournament(start_date=at(11, 0))
        await self.register(0)
        for now in (at(10, 15, 59), at(9, 16), at(10, 21)):  # 18:59 and the wrong evenings, Moscow being UTC+3
            await self.tick(now)
            self.assertEqual([], await self.told(self.kind))
        for now in (at(10, 16), at(10, 16, 1), at(10, 20, 59)):
            await self.tick(now)
            self.assertEqual(["p0"], await self.told(self.kind))
        ((_account, payload),) = await self.sent(self.kind)
        self.assertEqual({"tournament_id", "tournament_name"}, set(payload))

    async def test_the_evening_is_the_communitys_and_the_day_is_the_calendars(self) -> None:
        """The start day is UTC midnight whatever the zone; seven in the evening before it is another UTC day in some."""
        await self.set_tournament(start_date=at(11, 0))
        await self.register(0)
        for zone, early, evening in (
            ("America/Los_Angeles", at(11, 2, 59), at(11, 3)),
            ("Pacific/Kiritimati", at(10, 4, 59), at(10, 5)),
        ):
            with self.subTest(zone):
                await self.set_workspace(timezone=zone)
                await self.tick(early)
                self.assertEqual([], await self.told(self.kind))
                await self.tick(evening)
                self.assertEqual(["p0"], await self.told(self.kind))
                async with self.Session() as s:
                    await self._forget(s)
                    await s.commit()

    async def test_only_standing_approvals_and_a_moved_start_is_told_again(self) -> None:
        await self.set_tournament(start_date=at(11, 0))
        await self.register(0)
        await self.register(1, status="pending")
        await self.set_entry(await self.register(2), deleted_at=NOW)
        await self.register(3, deleted_at=NOW)
        await self.tick(at(10, 16))
        self.assertEqual(["p0"], await self.told(self.kind))
        await self.set_tournament(start_date=at(12, 0))
        await self.tick(at(11, 16))
        self.assertEqual(["p0", "p0"], await self.told(self.kind))

    async def test_a_finished_tournament_is_not_ahead(self) -> None:
        await self.set_tournament(start_date=at(11, 0), status=enums.TournamentStatus.COMPLETED, is_finished=True)
        await self.register(0)
        await self.tick(at(10, 16))
        self.assertEqual([], await self.told(self.kind))


class CheckInClosingTests(ReminderCase):
    kind = "check_in.closing"

    async def window(self, starts_at: datetime, ends_at: datetime | None) -> None:
        schedule = models.FlowNodeSchedule
        await self.change(
            sa.delete(schedule).where(schedule.node_id == self.node_id),
            sa.insert(schedule).values(node_id=self.node_id, phase="check_in", starts_at=starts_at, ends_at=ends_at),
        )

    async def test_half_an_hour_or_half_of_a_short_window(self) -> None:
        await self.register(0)
        await self.register(1, checked_in=True)
        for length, lead in ((180, 30), (40, 20)):
            with self.subTest(length):
                ends_at = NOW + minutes(length)
                await self.window(NOW, ends_at)
                await self.tick(ends_at - minutes(lead) - timedelta(seconds=1))
                self.assertEqual([], await self.told(self.kind))
                await self.tick(ends_at - minutes(lead))
                await self.tick(ends_at - minutes(1))
                self.assertEqual(["p0"], await self.told(self.kind))
                async with self.Session() as s:
                    await self._forget(s)
                    await s.commit()

    async def test_an_extended_check_in_is_told_again_with_its_new_end(self) -> None:
        await self.register(0)
        await self.window(NOW - minutes(60), NOW + minutes(30))
        await self.tick()
        await self.window(NOW - minutes(60), NOW + minutes(60))
        await self.tick(NOW + minutes(30))
        ends = [datetime.fromisoformat(payload["closes_at"]) for _account, payload in await self.sent(self.kind)]
        self.assertEqual([NOW + minutes(30), NOW + minutes(60)], ends)

    async def test_nothing_outside_a_running_check_in(self) -> None:
        await self.register(0)
        await self.window(NOW - minutes(60), None)
        await self.tick()
        await self.window(NOW - minutes(60), NOW)
        await self.tick()
        await self.window(NOW - minutes(60), NOW + minutes(10))
        await self.change(sa.update(models.FlowNode).where(models.FlowNode.id == self.node_id).values(status="closed"))
        await self.tick()
        self.assertEqual([], await self.told(self.kind))


class EncounterSoonTests(ReminderCase):
    kind = "encounter.soon"

    async def test_fifteen_minutes_before_to_both_rosters_once(self) -> None:
        await self.encounter(0, 1, scheduled_at=NOW)
        await self.tick(NOW - minutes(16))
        self.assertEqual([], await self.told(self.kind))
        for early in (15, 14, 0, -30):
            await self.tick(NOW - minutes(early))
        sent = await self.sent(self.kind)
        self.assertEqual(["p0", "p1"], sorted(account for account, _payload in sent))
        payload = sent[0][1]
        self.assertEqual((["t0", "t1"], False), (payload["team_names"], payload["delayed"]))
        self.assertEqual(NOW, datetime.fromisoformat(payload["scheduled_at"]))

    async def test_two_replicas_at_once_send_one_reminder_each(self) -> None:
        await self.encounter(0, 1, scheduled_at=NOW)
        await asyncio.gather(*(self.tick(NOW - minutes(15)) for _ in range(3)))
        self.assertEqual(["p0", "p1"], await self.told(self.kind))

    async def test_not_without_an_opponent_a_public_stage_or_a_running_tournament(self) -> None:
        await self.encounter(0, None, scheduled_at=NOW)
        await self.encounter(1, 2, scheduled_at=NOW, started_at=NOW - minutes(20))
        await self.complete(await self.encounter(1, 3, scheduled_at=NOW))
        await self.tick(NOW - minutes(10))
        ready = await self.encounter(0, 1, scheduled_at=NOW)
        stage = models.Stage.id == self.stage_id
        await self.change(sa.update(models.Stage).where(stage).values(is_published=False))
        await self.tick(NOW - minutes(10))
        await self.change(sa.update(models.Stage).where(stage).values(is_published=True))
        await self.set_tournament(status=enums.TournamentStatus.COMPLETED)
        await self.tick(NOW - minutes(10))
        self.assertEqual([], await self.told(self.kind))
        await self.set_tournament(status=enums.TournamentStatus.LIVE)
        await self.tick(NOW - minutes(10))
        self.assertEqual({ready}, {payload["encounter_id"] for _account, payload in await self.sent(self.kind)})

    async def test_a_team_in_its_previous_match_is_told_right_after_it(self) -> None:
        async def pick_ban(encounter_id: int) -> None:
            async with self.Session() as s:
                s.add(
                    models.PickBanSession(
                        encounter_id=encounter_id,
                        kind=enums.PickBanKind.MAP,
                        pool_json={},
                        seed_source=enums.VetoSeedSource.FALLBACK_FIRST_SLOT,
                        resolved_sequence_json=[],
                        ruleset_json={},
                        started_at=NOW - minutes(60),
                    )
                )
                await s.commit()

        async def ready(encounter_id: int) -> None:
            async with self.Session() as s:
                seats = sa.select(models.EncounterTeam.id).where(models.EncounterTeam.encounter_id == encounter_id)
                for seat_id in (await s.scalars(seats)).all():
                    s.add(
                        models.EncounterReadiness(
                            encounter_id=encounter_id, encounter_team_id=seat_id, created_at=NOW - minutes(60)
                        )
                    )
                await s.commit()

        for name, columns, act in (
            ("started by hand", {"started_at": NOW - minutes(60)}, None),
            ("a pick-ban", {}, pick_ban),
            ("both captains ready", {}, ready),
            ("past its hour", {"scheduled_at": NOW - minutes(60)}, None),
        ):
            with self.subTest(name):
                previous = await self.encounter(0, 1, **columns)
                if act is not None:
                    await act(previous)
                following = await self.encounter(0, 2, scheduled_at=NOW)
                await self.tick(NOW - minutes(15))
                await self.tick(NOW + minutes(5))
                told = [(who, p["delayed"]) for who, p in await self.sent(self.kind) if p["encounter_id"] == following]
                self.assertEqual([("p2", False)], told)
                await self.complete(previous)
                await self.tick(NOW + minutes(6))
                await self.tick(NOW + minutes(7))
                told = [(who, p["delayed"]) for who, p in await self.sent(self.kind) if p["encounter_id"] == following]
                self.assertEqual([("p2", False), ("p0", True)], told)
                await self.change(sa.delete(models.Encounter).where(models.Encounter.id.in_([previous, following])))
                async with self.Session() as s:
                    await self._forget(s)
                    await s.commit()

    async def test_a_preview_or_a_match_without_an_opponent_keeps_nobody_waiting(self) -> None:
        async with self.Session() as s:
            preview = models.Stage(
                tournament_id=self.tournament_id,
                scoring_rule_id=self.rule_id,
                name="Preview",
                stage_type=enums.StageType.SINGLE_ELIMINATION,
                order=2,
            )
            s.add(preview)
            await s.flush()
            item = models.StageItem(stage_id=preview.id, name="A", type=enums.StageItemType.SINGLE_BRACKET, order=0)
            s.add(item)
            await s.commit()
        await self.encounter(0, 1, stage_id=preview.id, item_id=item.id, scheduled_at=NOW - minutes(60))
        await self.encounter(2, None, scheduled_at=NOW - minutes(60))
        await self.encounter(0, 2, scheduled_at=NOW)
        await self.tick(NOW)
        self.assertEqual(["p0", "p2"], await self.told(self.kind))

    async def test_a_match_that_ended_or_is_being_played_is_not_ahead(self) -> None:
        for name, columns in {
            "ended": {"ended_at": NOW - minutes(5)},
            "a map is on": {"status": enums.EncounterStatus.PENDING, "current_game_position": 1},
        }.items():
            with self.subTest(name):
                encounter_id = await self.encounter(0, 1, scheduled_at=NOW, **columns)
                await self.tick(NOW)
                self.assertEqual([], await self.told(self.kind))
                await self.set_encounter(encounter_id, ended_at=None, current_game_position=None)
                await self.tick(NOW)
                self.assertEqual(["p0", "p1"], await self.told(self.kind))
                await self.change(sa.delete(models.Encounter).where(models.Encounter.id == encounter_id))
                async with self.Session() as s:
                    await self._forget(s)
                    await s.commit()

    async def test_whoever_left_after_the_teams_were_formed_is_not_reminded(self) -> None:
        """The roster row stays; ``p1`` was put on theirs by an organizer and never signed up."""
        await self.register(2)
        entry_id = await self.register(0)
        for index, status in enumerate(("withdrawn", "rejected", "banned")):
            with self.subTest(status):
                await self.set_entry(entry_id, status=status)
                encounter_id = await self.encounter(0, 1, scheduled_at=NOW + minutes(index))
                await self.tick(NOW)
                self.assertEqual(["p1"], await self.told(self.kind))
                await self.change(sa.delete(models.Encounter).where(models.Encounter.id == encounter_id))
                async with self.Session() as s:
                    await self._forget(s)
                    await s.commit()
        async with self.Session() as s:
            node = models.FlowNode(tournament_id=self.tournament_id, kind="registration", name="R2", status="open")
            s.add(node)
            await s.flush()
            entry = await s.get_one(models.RegistrationEntry, entry_id)
            s.add(
                models.RegistrationEntry(
                    registration_node_id=node.id, registration_id=entry.registration_id, status="approved"
                )
            )
            await s.commit()
        await self.encounter(0, 2, scheduled_at=NOW)
        await self.tick(NOW)
        self.assertEqual(["p0", "p2"], await self.told(self.kind))

    async def test_a_previous_match_nobody_closed_is_waited_for_three_hours(self) -> None:
        await self.encounter(0, 1, started_at=NOW - minutes(170))
        await self.encounter(0, 2, scheduled_at=NOW)
        await self.tick(NOW)
        self.assertEqual(["p2"], await self.told(self.kind))
        await self.tick(NOW + minutes(10))
        self.assertEqual(["p0", "p2"], await self.told(self.kind))

    async def test_the_reminder_dies_three_hours_after_the_matchs_time(self) -> None:
        previous = await self.encounter(0, 1, started_at=NOW + minutes(20))
        await self.encounter(0, 2, scheduled_at=NOW)
        await self.tick(NOW + minutes(179))
        self.assertEqual(["p2"], await self.told(self.kind))
        await self.complete(previous)
        await self.tick(NOW + minutes(180))
        self.assertEqual(["p2"], await self.told(self.kind))

    async def test_two_late_matches_do_not_wait_for_each_other(self) -> None:
        first = await self.encounter(0, 1, scheduled_at=NOW)
        await self.encounter(0, 2, scheduled_at=NOW + minutes(5))
        await self.tick(NOW + minutes(10))
        rows = [(who, payload["encounter_id"]) for who, payload in await self.sent(self.kind)]
        self.assertEqual([first], [encounter_id for who, encounter_id in rows if who == "p0"])

    async def test_a_moved_match_is_a_new_reminder(self) -> None:
        encounter_id = await self.encounter(0, 1, scheduled_at=NOW)
        await self.tick(NOW - minutes(15))
        await self.set_encounter(encounter_id, scheduled_at=NOW + minutes(90))
        await self.tick(NOW)
        self.assertEqual(2, len(await self.told(self.kind)))
        await self.tick(NOW + minutes(75))
        self.assertEqual(["p0", "p0", "p1", "p1"], await self.told(self.kind))

    async def test_whoever_has_just_heard_of_the_match_is_not_reminded(self) -> None:
        for heard, expected in ((29, []), (31, ["p0", "p1"])):
            with self.subTest(heard):
                encounter_id = await self.encounter(0, 1, scheduled_at=NOW)
                async with self.Session() as s:
                    await lifecycle_notifier.on_encounter_changed(s, await s.get_one(models.Encounter, encounter_id))
                    await s.commit()
                row = models.Notification
                await self.change(
                    sa.update(row)
                    .where(row.source_workspace_id == self.workspace_id)
                    .values(published_at=NOW - minutes(heard))
                )
                await self.tick(NOW - minutes(15))
                self.assertEqual(expected, await self.told(self.kind))
                await self.change(sa.delete(models.Encounter).where(models.Encounter.id == encounter_id))


class MixSoonTests(ReminderCase):
    kind = "mix.soon"

    async def mix(
        self,
        *,
        starts_at: datetime = NOW + minutes(30),
        remind_at: datetime | None = NOW,
        status: str = "draft",
        signed_up: tuple[tuple[int, float], ...] = ((0, -60),),
    ) -> int:
        """A mix of this community; ``signed_up`` is ``(member, minutes from NOW they joined the roster)``."""
        async with self.Session() as s:
            rule = models.ScoringRule(
                workspace_id=self.workspace_id, preset="wins", game_formula="win", end_formula=WINS_END_FORMULA
            )
            s.add(rule)
            await s.flush()
            game = models.CustomGame(
                workspace_id=self.workspace_id,
                scoring_rule_id=rule.id,
                name="Friday",
                status=status,
                starts_at=starts_at,
                remind_at=remind_at,
            )
            s.add(game)
            await s.flush()
            s.add_all(
                models.CustomGamePlayer(
                    custom_game_id=game.id, workspace_member_id=self.members[index], created_at=NOW + minutes(joined)
                )
                for index, joined in signed_up
            )
            await s.commit()
            return game.id

    async def _sign_up(self, mix_id: int, index: int) -> None:
        await self.change(
            sa.insert(models.CustomGamePlayer).values(custom_game_id=mix_id, workspace_member_id=self.members[index])
        )

    async def set_mix(self, mix_id: int, **values: object) -> None:
        await self.change(sa.update(models.CustomGame).where(models.CustomGame.id == mix_id).values(**values))

    async def test_everyone_signed_up_is_told_half_an_hour_before_and_once(self) -> None:
        """The bench and whoever stepped away too: they signed up, and it is them the host may call. The worker may
        have been down at the mark, so any tick before the start still sends."""
        mix_id = await self.mix(signed_up=((0, -60), (1, -60), (2, 0)))
        player = models.CustomGamePlayer
        await self.change(
            sa.update(player)
            .where(player.custom_game_id == mix_id, player.workspace_member_id == self.members[1])
            .values(participation="benched"),
            sa.update(player)
            .where(player.custom_game_id == mix_id, player.workspace_member_id == self.members[2])
            .values(away=True),
        )
        await self.tick(NOW - timedelta(seconds=1))
        self.assertEqual([], await self.told(self.kind))
        for late in (0, 1, 25):
            await self.tick(NOW + minutes(late))
            self.assertEqual(["p0", "p1", "p2"], await self.told(self.kind))
        payload = (await self.sent(self.kind))[0][1]
        self.assertEqual(
            {"custom_game_id": mix_id, "mix_name": "Friday", "scheduled_at": "2026-12-10T15:30:00Z"}, payload
        )

    async def _tick_held_before_writing(self, during) -> None:
        """A tick that has picked its mixes and waits with the notifications while ``during()`` runs."""
        picked, go_on = asyncio.Event(), asyncio.Event()
        insert_once = notifications._insert_once

        async def held(session, values):
            if not picked.is_set():
                picked.set()
                await go_on.wait()
            return await insert_once(session, values)

        with patch.object(notifications, "_insert_once", held):
            tick = asyncio.create_task(self.tick())
            await asyncio.wait_for(picked.wait(), timeout=30)
            try:
                await during()
            finally:
                go_on.set()
                await tick

    async def test_two_ticks_at_once_send_one_reminder_each(self) -> None:
        await self.mix(signed_up=((0, -60), (1, -60)))

        async def another_tick() -> None:
            # It neither waits for the first one nor sends beside it.
            await asyncio.wait_for(self.tick(), timeout=30)
            self.assertEqual([], await self.told(self.kind))

        await self._tick_held_before_writing(another_tick)
        await self.tick(NOW + minutes(1))
        # ``sent`` asserts one delivery event, so one DM, per row.
        self.assertEqual(["p0", "p1"], await self.told(self.kind))

    async def _change_while_reminding(self, **values: object) -> None:
        """The host changes the mix after the tick picked it and before it wrote."""
        mix_id = await self.mix()
        changes: list[asyncio.Task] = []

        async def change() -> None:
            changes.append(asyncio.create_task(self.set_mix(mix_id, **values)))
            done, _pending = await asyncio.wait(changes, timeout=0.5)
            self.assertEqual(set(), done)
            # A sign-up goes through meanwhile.
            await asyncio.wait_for(self._sign_up(mix_id, 3), timeout=30)

        await self._tick_held_before_writing(change)
        await changes[0]

    async def test_a_close_or_a_new_time_waits_for_a_reminder_being_written(self) -> None:
        later = {"starts_at": NOW + minutes(150), "remind_at": NOW + minutes(120)}
        for name, values in (("closed", {"status": "completed"}), ("rescheduled", later)):
            with self.subTest(name):
                await self._change_while_reminding(**values)
                # The reminder came first and was true when it was written; the change says no more by itself.
                await self.tick(NOW + minutes(1))
                self.assertEqual(["p0"], await self.told(self.kind))
                async with self.Session() as s:
                    await self._forget(s)
                    await s.commit()

    async def test_a_mix_being_closed_or_moved_is_left_to_the_next_tick(self) -> None:
        later = {"starts_at": NOW + minutes(150), "remind_at": NOW + minutes(120)}
        for name, values in (("closed", {"status": "completed"}), ("rescheduled", later)):
            with self.subTest(name):
                mix_id = await self.mix()
                game = models.CustomGame
                async with self.Session() as host:
                    # As every host write does: the locked row, then the change.
                    await host.execute(sa.select(game.id).where(game.id == mix_id).with_for_update())
                    await host.execute(sa.update(game).where(game.id == mix_id).values(**values))
                    await asyncio.wait_for(self.tick(), timeout=30)
                    await host.commit()
                await self.tick(NOW + minutes(1))
                self.assertEqual([], await self.told(self.kind))

    async def test_a_waiting_dm_is_dropped_once_the_plan_changed(self) -> None:
        now = datetime.now(UTC)
        starts_at = now + minutes(20)
        mix_id = await self.mix(starts_at=starts_at, remind_at=now - minutes(10), signed_up=((0, -1_000_000),))
        await self.tick(now)
        account = self.accounts["p0"]

        async def skipped() -> str | None:
            async with self.Session() as s:
                row = await s.scalar(
                    sa.select(models.Notification).where(models.Notification.recipient_auth_user_id == account)
                )
                return (await dm_skips(s, account, [row])).get(row.id)

        self.assertIsNone(await skipped())
        for name, change in (
            ("closed", {"status": "completed"}),
            ("cancelled", {"status": "cancelled"}),
            ("moved", {"starts_at": starts_at + minutes(60)}),
            ("cleared", {"starts_at": None}),
        ):
            with self.subTest(name):
                await self.set_mix(mix_id, **change)
                self.assertEqual("skipped_mix_changed", await skipped())
                await self.set_mix(mix_id, status="balanced", starts_at=starts_at)
                self.assertIsNone(await skipped())
        member, row = models.WorkspaceMember, models.CustomGamePlayer
        removed = sa.update(member).where(member.id == self.members[0])
        await self.change(removed.values(removed_at=now))
        self.assertEqual("skipped_mix_changed", await skipped())
        await self.change(removed.values(removed_at=None))
        self.assertIsNone(await skipped())
        # Off the roster, while somebody else is still on it.
        await self._sign_up(mix_id, 1)
        await self.change(
            sa.delete(row).where(row.custom_game_id == mix_id, row.workspace_member_id == self.members[0])
        )
        self.assertEqual("skipped_mix_changed", await skipped())
        await self._sign_up(mix_id, 0)
        self.assertIsNone(await skipped())
        # Unchanged, but it has begun.
        with patch("shared.repository.notification_recipients.datetime", wraps=datetime) as clock:
            clock.now.return_value = starts_at
            self.assertEqual("skipped_mix_changed", await skipped())
        # The inbox keeps its row whatever became of the message.
        self.assertEqual(["p0"], await self.told(self.kind))

    async def test_a_moved_start_is_a_new_reminder(self) -> None:
        mix_id = await self.mix()
        await self.tick()
        await self.set_mix(mix_id, starts_at=NOW + minutes(150), remind_at=NOW + minutes(120))
        await self.tick(NOW + minutes(1))
        self.assertEqual(1, len(await self.told(self.kind)))
        await self.tick(NOW + minutes(120))
        starts = [payload["scheduled_at"] for _account, payload in await self.sent(self.kind)]
        self.assertEqual(["2026-12-10T15:30:00Z", "2026-12-10T17:30:00Z"], starts)
        # Back to the time everybody has already been told about.
        await self.set_mix(mix_id, starts_at=NOW + minutes(30), remind_at=NOW)
        await self.tick(NOW + minutes(2))
        self.assertEqual(2, len(await self.told(self.kind)))

    async def test_a_closed_mix_a_start_set_too_late_and_a_start_already_past_say_nothing(self) -> None:
        await self.mix(status="completed")
        await self.mix(status="cancelled")
        await self.mix(starts_at=NOW + minutes(20), remind_at=None)
        await self.mix(starts_at=NOW, remind_at=NOW - minutes(30))
        await self.tick()
        self.assertEqual([], await self.told(self.kind))
        await self.mix(status="balanced")
        await self.tick()
        self.assertEqual(["p0"], await self.told(self.kind))

    async def test_whoever_signed_up_after_the_mark_is_not_reminded(self) -> None:
        await self.mix(signed_up=((0, -1), (1, 1)))
        await self.tick(NOW + minutes(2))
        self.assertEqual(["p0"], await self.told(self.kind))

    async def test_a_member_without_an_account_is_skipped(self) -> None:
        await self.mix(signed_up=((0, -60), (1, -60)))
        await self.change(sa.update(models.User).where(models.User.id == self.players[1]).values(auth_user_id=None))
        await self.tick()
        self.assertEqual(["p0"], await self.told(self.kind))

    async def test_whoever_was_removed_from_the_community_is_not_reminded(self) -> None:
        await self.mix(signed_up=((0, -60), (1, -60)))
        member = models.WorkspaceMember
        await self.change(sa.update(member).where(member.id == self.members[1]).values(removed_at=NOW))
        await self.tick()
        self.assertEqual(["p0"], await self.told(self.kind))


class TickTests(ReminderCase):
    async def test_a_broken_step_does_not_stop_the_others(self) -> None:
        await self.encounter(0, 1, scheduled_at=NOW)
        broken = AsyncMock(side_effect=RuntimeError("broken"))
        with (
            patch.object(reminders, "remind_tournament_tomorrow", broken),
            patch.object(reminders.logger, "exception") as logged,
        ):
            await self.tick(NOW)
        broken.assert_awaited_once()
        logged.assert_called_once()
        self.assertEqual(["p0", "p1"], await self.told("encounter.soon"))
