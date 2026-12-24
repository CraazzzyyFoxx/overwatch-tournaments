"""The favourites pipeline on the real Postgres: what fans hear, once, and what they never hear."""

from __future__ import annotations

import asyncio
from datetime import datetime

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.repository import FavoriteEventRepository
from src.services.notifications.favorites import KINDS
from tests._reminder_case import NOW, ReminderCase, minutes


class FavoriteCase(ReminderCase):
    async def star(self, fan: str, *players: int, at: datetime = NOW - minutes(600)) -> None:
        async with self.Session() as s:
            s.add_all(
                models.FavoritePlayer(auth_user_id=self.accounts[fan], player_id=self.players[index], created_at=at)
                for index in players
            )
            await s.commit()

    async def events(self) -> list[tuple[str, int, bool]]:
        """``(kind, player, announced)``."""
        event = models.FavoriteEvent
        async with self.Session() as s:
            rows = await s.scalars(sa.select(event).where(event.tournament_id == self.tournament_id).order_by(event.id))
            return [(row.kind, self.players.index(row.player_id), row.announced_at is not None) for row in rows]

    async def go_live(self, index: int, *, at: datetime = NOW, seen: datetime | None = None, login: str = "Pov") -> int:
        """``p<index>`` consents to show ``login`` and starts a broadcast on it; returns the session's id."""
        entry_id = await self.register(index, at=NOW - minutes(900), stream_pov=True)
        async with self.Session() as s:
            entry = await s.get_one(models.RegistrationEntry, entry_id)
            s.add(
                models.RegistrationIdentity(
                    registration_id=entry.registration_id,
                    provider="twitch",
                    handle=login,
                    handle_normalized=login.lower(),
                )
            )
            stream = models.StreamSession(
                tournament_id=self.tournament_id,
                user_id=self.players[index],
                channel=login.lower(),
                broadcaster_id=f"b{index}",
                stream_id=f"{self.tag}-{index}",
                started_at=at,
                last_seen_at=seen or at,
            )
            s.add(stream)
            await s.commit()
            return stream.id

    async def finish(self, places: dict[int, int], *, at: datetime = NOW, **values: object) -> None:
        await self.change(
            sa.update(models.FlowNode)
            .where(models.FlowNode.stage_id == self.stage_id)
            .values(status="completed", completed_at=at),
            sa.insert(models.ParticipantResult).values(
                [
                    {
                        "tournament_id": self.tournament_id,
                        "workspace_member_id": self.members[index],
                        "final_team_id": self.teams[index],
                        "placement": place,
                        "field_size": 4,
                    }
                    for index, place in places.items()
                ]
            ),
        )
        await self.set_tournament(is_finished=True, status=enums.TournamentStatus.COMPLETED, **values)

    async def hide_list(self) -> None:
        await self.change(
            sa.insert(models.RegistrationForm).values(
                tournament_id=self.tournament_id, workspace_id=self.workspace_id, hide_registrations=True
            )
        )

    async def happen(self, kind: str) -> None:
        """``p0`` does what ``kind`` tells of, at ``NOW``."""
        if kind == "favorite.registered":
            await self.register(0)
        elif kind == "favorite.playing":
            await self.encounter(0, 1, scheduled_at=NOW + minutes(15))
        elif kind == "favorite.live":
            await self.go_live(0, seen=NOW + minutes(10))
        else:
            await self.finish({0: 1})

    async def start_over(self) -> None:
        here = self.tournament_id
        await self.change(
            sa.delete(models.FavoriteEvent).where(models.FavoriteEvent.tournament_id == here),
            sa.delete(models.Registration).where(models.Registration.tournament_id == here),
            sa.delete(models.RegistrationForm).where(models.RegistrationForm.tournament_id == here),
            sa.delete(models.Encounter).where(models.Encounter.tournament_id == here),
            sa.delete(models.StreamSession).where(models.StreamSession.tournament_id == here),
            sa.delete(models.ParticipantResult).where(models.ParticipantResult.tournament_id == here),
            sa.update(models.FlowNode)
            .where(models.FlowNode.stage_id == self.stage_id)
            .values(status="live", completed_at=None),
        )
        await self.set_tournament(is_finished=False, is_hidden=False, status=enums.TournamentStatus.LIVE)
        await self.set_workspace(is_hidden=False)
        async with self.Session() as s:
            await self._forget(s)
            await s.commit()


class EveryKindTests(FavoriteCase):
    async def test_a_fan_hears_once(self) -> None:
        await self.star("fan", 0)
        for kind in KINDS:
            with self.subTest(kind):
                await self.happen(kind)
                await self.tick(NOW)
                self.assertEqual([], await self.told(kind))
                for later in (10, 11, 12):
                    await self.tick(NOW + minutes(later))
                ((account, payload),) = await self.sent(kind)
                self.assertEqual("fan", account)
                self.assertEqual(
                    ([self.players[0]], [self.names[0]], 1),
                    (payload["player_ids"], payload["player_names"], payload["count"]),
                )
                self.assertEqual([(kind, 0, True)], [event for event in await self.events() if event[0] == kind])
                await self.start_over()

    async def test_nothing_public_may_not_show(self) -> None:
        """Hidden tournament or community, and for a sign-up a hidden participants list: before the event and between
        it and the message."""
        await self.star("fan", 0)
        for name, hide, kinds in (
            ("tournament", lambda: self.set_tournament(is_hidden=True), KINDS),
            ("community", lambda: self.set_workspace(is_hidden=True), KINDS),
            ("participants list", self.hide_list, ("favorite.registered",)),
        ):
            for kind in kinds:
                with self.subTest(name, kind=kind, hidden="before"):
                    await self.happen(kind)
                    await hide()
                    await self.tick(NOW)
                    await self.tick(NOW + minutes(10))
                    self.assertEqual(([], []), (await self.events(), await self.told(kind)))
                    await self.start_over()
                with self.subTest(name, kind=kind, hidden="after"):
                    await self.happen(kind)
                    await self.tick(NOW)
                    self.assertIn((kind, 0, False), await self.events())
                    await hide()
                    await self.tick(NOW + minutes(10))
                    self.assertEqual(([], []), (await self.events(), await self.told(kind)))
                    await self.start_over()

    async def test_a_hidden_participants_list_hides_only_the_sign_up(self) -> None:
        await self.star("fan", 0)
        for kind in KINDS:
            if kind == "favorite.registered":
                continue
            with self.subTest(kind):
                await self.hide_list()
                await self.happen(kind)
                await self.tick(NOW)
                await self.tick(NOW + minutes(10))
                self.assertEqual(["fan"], await self.told(kind))
                await self.start_over()

    async def test_neither_the_player_nor_a_later_star_nor_history(self) -> None:
        await self.star("p0", 0)
        await self.star("guest", 0, at=NOW + minutes(1))
        for kind in KINDS:
            with self.subTest(kind):
                await self.happen(kind)
                await self.tick(NOW + minutes(2))
                self.assertEqual([], await self.events())
                await self.start_over()
        await self.star("fan", 0)
        for kind in KINDS:
            with self.subTest(kind, fan=True):
                await self.happen(kind)
                await self.tick(NOW + minutes(3))
                await self.tick(NOW + minutes(10))
                self.assertEqual(["fan"], await self.told(kind))
                await self.start_over()
        for kind in KINDS:
            with self.subTest(kind, history=True):
                await self.happen(kind)
                await self.tick(NOW + minutes(61))
                await self.tick(NOW + minutes(75))
                self.assertEqual([], await self.told(kind))
                await self.start_over()

    async def test_replicas_share_the_work(self) -> None:
        await self.star("fan", 0)
        for kind in KINDS:
            with self.subTest(kind):
                await self.happen(kind)
                for later in (0, 10, 11):
                    await asyncio.gather(*(self.tick(NOW + minutes(later)) for _ in range(3)))
                self.assertEqual(["fan"], await self.told(kind))
                await self.start_over()

    async def test_a_replica_waits_for_the_other_instead_of_sharing_out_a_message(self) -> None:
        await self.star("fan", 0, 1)
        await self.register(0)
        await self.register(1)
        await self.tick(NOW)
        event = models.FavoriteEvent
        mine = sa.select(event).where(event.tournament_id == self.tournament_id).order_by(event.id)
        here = event.tournament_id == self.tournament_id

        async def tick_against(announced_at: datetime | None) -> None:
            """The tick, while another replica holds the first event and then stamps both, or gives up."""
            async with self.Session() as other:
                await other.scalars(mine.limit(1).with_for_update())
                ticking = asyncio.create_task(self.tick(NOW + minutes(10)))
                done, _ = await asyncio.wait({ticking}, timeout=0.5)
                self.assertFalse(done, "the tick did not wait for the rows")
                await other.execute(sa.update(event).where(here).values(announced_at=announced_at))
                await other.commit()
            await ticking

        await tick_against(NOW)
        self.assertEqual([], await self.told("favorite.registered"))
        await self.change(sa.update(event).where(here).values(announced_at=None))
        await tick_against(None)
        ((_account, payload),) = await self.sent("favorite.registered")
        self.assertEqual(2, payload["count"])

    async def test_an_event_that_came_while_waiting_gathers_its_own_window(self) -> None:
        """The other replica told the old event; the fresh one it did not see must not go out on its own at once."""
        await self.star("fan", 0, 1)
        await self.register(0)
        await self.register(1, at=NOW + minutes(9))
        await self.tick(NOW + minutes(9))
        event = models.FavoriteEvent
        old = event.player_id == self.players[0]
        async with self.Session() as other, self.Session() as waiting:
            await other.execute(sa.update(event).where(old).values(announced_at=NOW))
            locking = asyncio.create_task(
                FavoriteEventRepository().lock_due(waiting, kind="favorite.registered", before=NOW)
            )
            done, _ = await asyncio.wait({locking}, timeout=0.5)
            self.assertFalse(done)
            await other.commit()
            self.assertEqual([], await locking)


class RegisteredTests(FavoriteCase):
    kind = "favorite.registered"

    async def test_approvals_in_a_row_are_one_message_per_fan(self) -> None:
        await self.star("fan", 0, 1, 2)
        await self.star("guest", 1)
        await self.register(1, at=NOW)
        await self.register(0, at=NOW + minutes(5))
        await self.tick(NOW + minutes(9))
        self.assertEqual([], await self.told(self.kind))
        await self.register(2, at=NOW + minutes(10))
        await self.tick(NOW + minutes(10))
        sent = dict(await self.sent(self.kind))
        self.assertEqual({"fan", "guest"}, set(sent))
        self.assertEqual((self.names[:3], 3), (sent["fan"]["player_names"], sent["fan"]["count"]))
        self.assertEqual(self.players[:3], sent["fan"]["player_ids"])
        self.assertEqual((self.names[1:2], 1), (sent["guest"]["player_names"], sent["guest"]["count"]))

    async def test_an_approval_taken_back_is_not_told_and_a_second_one_never_twice(self) -> None:
        await self.star("fan", 0)
        entry_id = await self.register(0)
        await self.tick(NOW)
        await self.set_entry(entry_id, status="rejected")
        await self.tick(NOW + minutes(10))
        self.assertEqual([], await self.told(self.kind))
        for again in (20, 40):
            await self.set_entry(entry_id, status="approved", reviewed_at=NOW + minutes(again))
            await self.tick(NOW + minutes(again))
            await self.tick(NOW + minutes(again + 10))
            await self.set_entry(entry_id, status="rejected")
        self.assertEqual(["fan"], await self.told(self.kind))


class PlayingTests(FavoriteCase):
    kind = "favorite.playing"

    async def test_the_first_match_of_a_day_and_the_next_day_again(self) -> None:
        await self.star("fan", 0, 1, 2)
        first = await self.encounter(0, 1, scheduled_at=NOW)
        await self.tick(NOW - minutes(16))
        self.assertEqual([], await self.events())
        await self.tick(NOW - minutes(15))
        await self.tick(NOW - minutes(13))
        ((_account, payload),) = await self.sent(self.kind)
        self.assertEqual((first, 2), (payload["encounter_id"], payload["count"]))
        await self.complete(first)
        second = await self.encounter(0, 2, scheduled_at=NOW + minutes(120))
        await self.tick(NOW + minutes(105))
        await self.tick(NOW + minutes(107))
        self.assertEqual([1], [p["count"] for _who, p in (await self.sent(self.kind))[1:]])  # p2 alone
        await self.complete(second)
        # 00:20 of the next day in Moscow, still the same day in UTC.
        await self.encounter(0, 1, scheduled_at=NOW + minutes(380))
        await self.tick(NOW + minutes(365))
        await self.tick(NOW + minutes(367))
        self.assertEqual(2, (await self.sent(self.kind))[-1][1]["count"])

    async def test_a_match_after_midnight_belongs_to_its_own_day(self) -> None:
        """Its reminder is due on the evening before, which already had a match."""
        await self.star("fan", 0)
        evening = await self.encounter(0, 1, scheduled_at=NOW)
        await self.tick(NOW)
        await self.tick(NOW + minutes(2))
        await self.complete(evening)
        after_midnight = await self.encounter(0, 1, scheduled_at=NOW + minutes(365))  # 00:05 in Moscow
        await self.tick(NOW + minutes(350))
        await self.tick(NOW + minutes(352))
        await self.complete(after_midnight)
        await self.encounter(0, 1, scheduled_at=NOW + minutes(500))
        await self.tick(NOW + minutes(485))
        await self.tick(NOW + minutes(487))
        sent = [payload["encounter_id"] for _account, payload in await self.sent(self.kind)]
        self.assertEqual([evening, after_midnight], sent)

    async def test_a_match_that_ended_is_not_told(self) -> None:
        await self.star("fan", 0)
        encounter_id = await self.encounter(0, 1, scheduled_at=NOW + minutes(15), ended_at=NOW)
        await self.tick(NOW)
        self.assertEqual([], await self.events())
        await self.set_encounter(encounter_id, ended_at=None)
        await self.tick(NOW)
        self.assertEqual([(self.kind, 0, False)], await self.events())

    async def test_a_match_without_a_time_already_on_its_first_map_is_told_once(self) -> None:
        """An organizer may set the start and the first map in one edit."""
        await self.star("fan", 0)
        await self.encounter(0, 1, started_at=NOW, status=enums.EncounterStatus.PENDING, current_game_position=1)
        for later in (0, 2, 3):
            await self.tick(NOW + minutes(later))
        self.assertEqual(["fan"], await self.told(self.kind))

    async def test_players_of_different_matches_have_no_common_one(self) -> None:
        await self.star("fan", 0, 2)
        await self.encounter(0, 1, scheduled_at=NOW + minutes(15))
        await self.encounter(2, 3, started_at=NOW)
        await self.tick(NOW)
        await self.tick(NOW + minutes(2))
        ((_account, payload),) = await self.sent(self.kind)
        self.assertEqual(2, payload["count"])
        self.assertNotIn("encounter_id", payload)

    async def test_a_match_moved_before_the_message_is_told_at_its_new_time(self) -> None:
        await self.star("fan", 0)
        encounter_id = await self.encounter(0, 1, scheduled_at=NOW + minutes(15))
        await self.tick(NOW)
        await self.set_encounter(encounter_id, scheduled_at=NOW + minutes(75))
        await self.tick(NOW + minutes(2))
        self.assertEqual([], await self.told(self.kind))
        await self.tick(NOW + minutes(60))
        await self.tick(NOW + minutes(62))
        self.assertEqual(["fan"], await self.told(self.kind))

    async def test_not_a_preview_stage_nor_a_match_without_an_opponent(self) -> None:
        await self.star("fan", 0, 1)
        await self.encounter(0, None, scheduled_at=NOW + minutes(15))
        await self.tick(NOW)
        await self.encounter(0, 1, scheduled_at=NOW + minutes(15))
        await self.change(sa.update(models.Stage).where(models.Stage.id == self.stage_id).values(is_published=False))
        await self.tick(NOW)
        self.assertEqual([], await self.events())


class LiveTests(FavoriteCase):
    kind = "favorite.live"

    async def test_one_player_brings_the_channel_and_several_do_not(self) -> None:
        await self.star("fan", 0, 1)
        await self.star("guest", 0)
        await self.go_live(0, login="PovA")
        await self.go_live(1, login="PovB")
        await self.tick(NOW)
        await self.tick(NOW + minutes(2))
        sent = dict(await self.sent(self.kind))
        self.assertEqual("pova", sent["guest"]["channel"])
        self.assertNotIn("channel", sent["fan"])

    async def test_consent_taken_back_or_a_stream_that_ended_is_not_told(self) -> None:
        user, registration, stream = models.User, models.Registration, models.StreamSession
        await self.star("fan", 0)
        for name, statement in {
            "the checkbox": sa.update(registration)
            .where(registration.tournament_id == self.tournament_id)
            .values(stream_pov=False),
            "the veto": sa.update(user).where(user.id == self.players[0]).values(stream_visible=False),
            "another channel": sa.update(models.RegistrationIdentity)
            .where(
                models.RegistrationIdentity.registration_id.in_(
                    sa.select(registration.id).where(registration.tournament_id == self.tournament_id)
                )
            )
            .values(handle="other", handle_normalized="other"),
            "offline": sa.update(stream)
            .where(stream.tournament_id == self.tournament_id)
            .values(last_seen_at=NOW - minutes(4)),
        }.items():
            with self.subTest(name):
                await self.go_live(0, seen=NOW + minutes(2))
                await self.tick(NOW)
                self.assertIn((self.kind, 0, False), await self.events())
                await self.change(statement)
                await self.tick(NOW + minutes(2))
                self.assertEqual(([], []), (await self.events(), await self.told(self.kind)))
                await self.change(sa.update(user).where(user.id == self.players[0]).values(stream_visible=True))
                await self.start_over()


class PlacedTests(FavoriteCase):
    kind = "favorite.placed"

    async def test_the_podium_in_its_order(self) -> None:
        await self.star("fan", 0, 1, 2, 3)
        await self.star("guest", 3)
        await self.finish({0: 3, 1: 1, 2: 2, 3: 4})
        await self.tick(NOW)
        await self.tick(NOW + minutes(2))
        ((account, payload),) = await self.sent(self.kind)
        self.assertEqual("fan", account)
        self.assertEqual(([1, 2, 3], 3), (payload["places"], payload["count"]))
        self.assertEqual([self.players[index] for index in (1, 2, 0)], payload["player_ids"])

    async def test_a_corrected_place_and_an_old_tournament_are_not_news(self) -> None:
        await self.star("fan", 0, 1)
        await self.finish({0: 1, 1: 4})
        await self.tick(NOW)
        await self.change(
            sa.update(models.ParticipantResult)
            .where(models.ParticipantResult.workspace_member_id == self.members[0])
            .values(placement=4)
        )
        await self.tick(NOW + minutes(2))
        self.assertEqual([], await self.told(self.kind))
        await self.start_over()
        await self.finish({0: 1}, end_date=NOW - minutes(60 * 24 * 30))
        await self.tick(NOW)
        await self.tick(NOW + minutes(2))
        self.assertEqual([], await self.events())


class ManyPlayersTests(FavoriteCase):
    async def test_ten_are_named_and_all_are_counted(self) -> None:
        async with self.Session() as s:
            crowd = [models.User(name=f"{self.tag}-x{index:02}") for index in range(12)]
            s.add_all(crowd)
            await s.flush()
            self.players += [user.id for user in crowd]
            members = [models.WorkspaceMember(workspace_id=self.workspace_id, player_id=user.id) for user in crowd]
            s.add_all(members)
            await s.flush()
            self.members += [member.id for member in members]
            await s.commit()
        await self.star("fan", *range(4, 16))
        for index in range(4, 16):
            await self.register(index)
        await self.tick(NOW)
        await self.tick(NOW + minutes(10))
        ((_account, payload),) = await self.sent("favorite.registered")
        self.assertEqual((10, 10, 12), (len(payload["player_ids"]), len(payload["player_names"]), payload["count"]))
