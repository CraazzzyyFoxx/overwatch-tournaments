"""An intake opens, on the real Postgres: who is invited by name, who only sees it in the bell, and who hears nothing."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.repository.notification import NotificationPreferenceRepository
from shared.services.notification_dms import waited_too_long
from src.services.notifications.lifecycle import lifecycle_notifier
from tests._encounter_layer import add_scoring_rule
from tests._flow_case import FlowCase

NOW = datetime.now(UTC)
INVITE, BELL = "registration.invite", "registration.opened"


def days(count: float) -> timedelta:
    return timedelta(days=count)


class RegistrationNewsTests(FlowCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.accounts: dict[str, int] = {}
        self.players: dict[str, int] = {}
        async with self.Session() as s:
            elsewhere = models.Workspace(slug=f"{self.tag}-x", name="Elsewhere", disciplines_enabled=["overwatch"])
            s.add(elsewhere)
            await s.commit()
            self.elsewhere = elsewhere.id
        await self.change(models.Workspace, self.workspace_id, verification_status="verified")
        self.node_id = await self.node("registration", "open", name="Day 1")

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            mine = models.Notification.source_workspace_id == self.workspace_id
            ids = [str(row_id) for row_id in await s.scalars(sa.select(models.Notification.id).where(mine))]
            await s.execute(
                sa.delete(models.EventOutbox).where(
                    models.EventOutbox.routing_key == "notification.created",
                    models.EventOutbox.payload_json["notification_id"].as_string().in_(ids),
                )
            )
            await s.execute(
                sa.delete(models.EventOutbox).where(
                    models.EventOutbox.routing_key == "notification.broadcast",
                    models.EventOutbox.payload_json["workspace_id"].as_integer() == self.workspace_id,
                )
            )
            await s.execute(sa.delete(models.Notification).where(mine))
            await s.execute(sa.delete(models.Workspace).where(models.Workspace.id == self.elsewhere))
            await s.commit()
        await super().asyncTearDown()
        async with self.Session() as s:
            await s.execute(sa.delete(models.User).where(models.User.id.in_(self.players.values())))
            await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_(self.accounts.values())))
            await s.commit()

    async def people(self, *names: str, workspace_id: int | None = None, active: bool = True, **member) -> list[int]:
        """New accounts with a player, members of the community (or of ``workspace_id``); returns the member ids."""
        async with self.Session() as s:
            members = []
            for name in names:
                account = models.AuthUser(
                    email=f"{self.tag}-{name}@example.test", username=f"{self.tag}-{name}", is_active=active
                )
                s.add(account)
                await s.flush()
                player = models.User(name=f"{self.tag}-{name}#1", auth_user_id=account.id)
                s.add(player)
                await s.flush()
                self.accounts[name], self.players[name] = account.id, player.id
                members.append(
                    models.WorkspaceMember(
                        workspace_id=workspace_id or self.workspace_id, player_id=player.id, **member
                    )
                )
            s.add_all(members)
            await s.commit()
            return [row.id for row in members]

    async def played_tournament(
        self, *members: int, workspace_id: int | None = None, ago: float = 30, **columns: object
    ) -> None:
        """A tournament that ended ``ago`` days ago with ``members`` on one team."""
        async with self.Session() as s:
            slug = f"{self.tag}-{members[0]}"
            tournament = models.Tournament(
                **{
                    "workspace_id": workspace_id or self.workspace_id,
                    "name": slug,
                    "slug": slug,
                    "status": enums.TournamentStatus.COMPLETED,
                    "start_date": NOW - days(ago + 1),
                    "end_date": NOW - days(ago),
                    **columns,
                }
            )
            s.add(tournament)
            await s.flush()
            team = models.Team(tournament_id=tournament.id, name="T", balancer_name="T")
            s.add(team)
            await s.flush()
            s.add_all(
                models.Player(name="P", tournament_id=tournament.id, workspace_member_id=member, team_id=team.id)
                for member in members
            )
            await s.commit()

    async def played_swiss(self, member: int) -> None:
        """An individual Swiss of last week: a place in the personal table, no team roster."""
        async with self.Session() as s:
            tournament = models.Tournament(
                workspace_id=self.workspace_id,
                name="Swiss",
                slug=f"{self.tag}-swiss",
                status=enums.TournamentStatus.COMPLETED,
                start_date=NOW - days(7),
            )
            s.add(tournament)
            await s.flush()
            stage = models.Stage(
                tournament_id=tournament.id,
                name="Swiss",
                scoring_rule_id=(await add_scoring_rule(s, self.workspace_id)).id,
                stage_type=enums.StageType.INDIVIDUAL_SWISS,
                order=1,
            )
            s.add(stage)
            await s.flush()
            s.add(
                models.PlayerStanding(
                    tournament_id=tournament.id,
                    stage_id=stage.id,
                    workspace_member_id=member,
                    display_name="P",
                    role="tank",
                    start_rank=1,
                    rank=1,
                )
            )
            await s.commit()

    async def mix(self, *, seated: int, sat_out: int | None = None, workspace_id: int | None = None) -> None:
        """A mix with one recorded round; ``sat_out`` signed up and was busy elsewhere while it was played."""
        workspace_id = workspace_id or self.workspace_id
        async with self.Session() as s:
            rule = await add_scoring_rule(s, workspace_id)
            game = models.CustomGame(workspace_id=workspace_id, name="Mix", scoring_rule_id=rule.id)
            s.add(game)
            await s.flush()
            encounter = models.Encounter(
                workspace_id=workspace_id,
                discipline="overwatch",
                custom_game_id=game.id,
                scoring_rule_id=rule.id,
                name="A vs B",
                slot_count=2,
                best_of=1,
            )
            s.add(encounter)
            await s.flush()
            signed_up = [member for member in (seated, sat_out) if member is not None]
            s.add_all(
                models.CustomGamePlayer(custom_game_id=game.id, workspace_member_id=member) for member in signed_up
            )
            s.add(
                models.CustomGameRound(
                    encounter_id=encounter.id,
                    lobby_index=0,
                    members=[
                        models.CustomGameRoundMember(workspace_member_id=member, busy=member == sat_out)
                        for member in signed_up
                    ],
                )
            )
            await s.commit()

    async def register(self, member: int, *, status: str = "approved") -> None:
        async with self.Session() as s:
            registration = models.Registration(tournament_id=self.tournament_id, workspace_member_id=member)
            s.add(registration)
            await s.flush()
            s.add(
                models.RegistrationEntry(
                    registration_node_id=self.node_id, registration_id=registration.id, status=status
                )
            )
            await s.commit()

    async def open(self, node_id: int | None = None) -> None:
        async with self.Session() as s:
            tournament = await s.get_one(models.Tournament, self.tournament_id)
            await lifecycle_notifier.on_node_entered(
                s, tournament, await s.get_one(models.FlowNode, node_id or self.node_id)
            )
            await s.commit()

    async def change(self, model: type, row_id: int, **values: object) -> None:
        async with self.Session() as s:
            await s.execute(sa.update(model).where(model.id == row_id).values(**values))
            await s.commit()

    async def rows(self, name: str) -> list[models.Notification]:
        async with self.Session() as s:
            return list(
                await s.scalars(
                    sa.select(models.Notification)
                    .where(models.Notification.recipient_auth_user_id == self.accounts[name])
                    .order_by(models.Notification.id)
                )
            )

    async def heard(self) -> dict[str, list[str]]:
        """What each account was told, by kind; who was told nothing is absent."""
        return {name: [row.kind for row in rows] for name in self.accounts if (rows := await self.rows(name))}

    async def posts(self) -> list[dict]:
        async with self.Session() as s:
            rows = await s.scalars(
                sa.select(models.EventOutbox.payload_json).where(
                    models.EventOutbox.routing_key == "notification.broadcast",
                    models.EventOutbox.payload_json["workspace_id"].as_integer() == self.workspace_id,
                )
            )
            return list(rows)

    async def test_who_played_here_is_invited_and_who_may_care_sees_it_in_the_bell(self) -> None:
        roster, long_ago, hidden, upcoming, seated, sat_out, swiss, _newcomer, registered, withdrawn = (
            await self.people(
                "roster", "long ago", "hidden", "upcoming", "seated", "sat out", "swiss", "newcomer", "registered",
                "withdrawn",
            )
        )  # fmt: skip
        (inactive,) = await self.people("inactive", active=False)
        await self.people("observed", observed_only=True)
        (left,) = await self.people("left after playing", removed_at=NOW)
        await self.people("left", removed_at=NOW)
        neighbour, neighbour_mix, other_game = await self.people(
            "neighbour", "neighbour in a mix", "other game", workspace_id=self.elsewhere
        )

        await self.played_tournament(roster, registered, withdrawn, inactive, left)
        await self.played_tournament(long_ago, ago=366)
        await self.played_tournament(hidden, is_hidden=True)
        await self.played_tournament(upcoming, ago=-5)
        await self.played_swiss(swiss)
        await self.mix(seated=seated, sat_out=sat_out)
        await self.played_tournament(neighbour, workspace_id=self.elsewhere)
        await self.mix(seated=neighbour_mix, workspace_id=self.elsewhere)
        await self.played_tournament(other_game, workspace_id=self.elsewhere, discipline="lol")
        await self.register(registered)
        await self.register(withdrawn, status="withdrawn")

        await self.open()

        invited = ("roster", "seated", "swiss", "left after playing")
        bell = ("long ago", "hidden", "upcoming", "sat out", "newcomer", "neighbour", "neighbour in a mix")
        self.assertEqual({name: [INVITE] for name in invited} | {name: [BELL] for name in bell}, await self.heard())

    async def link_discord(self, name: str) -> str:
        """Connects one more Discord account to ``name``; returns its id."""
        async with self.Session() as s:
            discord_id = str(uuid4().int)[:18]
            s.add(
                models.OAuthConnection(
                    auth_user_id=self.accounts[name], provider="discord", provider_user_id=discord_id, username=name
                )
            )
            await s.commit()
            return discord_id

    async def test_a_waiting_message_follows_the_account_it_was_addressed_to(self) -> None:
        (roster,) = await self.people("roster")
        await self.played_tournament(roster)
        await self.open()
        (invite,) = await self.rows("roster")
        message = models.DiscordMessage(target=await self.link_discord("roster"), notification_id=invite.id)

        async def skipped() -> str | None:
            async with self.Session() as s:
                return await waited_too_long(s, message)

        await self.link_discord("roster")
        self.assertIsNone(await skipped(), "a second account does not take over from the first")
        connection = models.OAuthConnection
        for provider_id in (connection.provider_user_id == message.target, sa.true()):  # one of two, then the other
            async with self.Session() as s:
                mine = connection.auth_user_id == self.accounts["roster"]
                await s.execute(sa.delete(connection).where(mine, provider_id))
                await s.commit()
            self.assertEqual("skipped_account_changed", await skipped())

    async def test_an_invitation_that_waited_too_long_is_not_sent(self) -> None:
        """The bot asks again before each one leaves: what was true when the intake opened may not be any more."""
        (roster, _other) = await self.people("roster", "other")
        await self.played_tournament(roster)
        await self.open()
        (invite,) = await self.rows("roster")
        linked = await self.link_discord("roster")
        message = models.DiscordMessage(target=linked, notification_id=invite.id)

        async def skipped() -> str | None:
            async with self.Session() as s:
                return await waited_too_long(s, message)

        self.assertIsNone(await skipped())
        for model, row_id, change, back in (
            (models.FlowNode, self.node_id, {"status": "closed"}, {"status": "open"}),
            (models.Tournament, self.tournament_id, {"is_hidden": True}, {"is_hidden": False}),
            (models.Tournament, self.tournament_id, {"status": "archived"}, {"status": "live"}),
            (models.Workspace, self.workspace_id, {"is_hidden": True}, {"is_hidden": False}),
        ):
            await self.change(model, row_id, **change)
            self.assertEqual("skipped_invitation_over", await skipped(), change)
            await self.change(model, row_id, **back)
        self.assertIsNone(await skipped())

        await self.change(models.Tournament, self.tournament_id, discord_dms_enabled=False)
        self.assertEqual("skipped_tournament_muted", await skipped())
        await self.change(models.Tournament, self.tournament_id, discord_dms_enabled=True)

        await self.register(roster)
        self.assertEqual("skipped_invitation_over", await skipped())

    async def deny(self, name: str, workspace_id: int | None) -> None:
        """``name`` may not register themselves, in one community or (``None``) in any."""
        permission = models.Permission
        async with self.Session() as s:
            permission_id = await s.scalar(
                sa.select(permission.id).where(
                    permission.resource == "registration", permission.action == "self_register"
                )
            )
            if permission_id is None:
                row = permission(name="registration.self_register", resource="registration", action="self_register")
                s.add(row)
                await s.flush()
                permission_id = row.id
                self.addAsyncCleanup(self._drop_permission, permission_id)
            s.add(
                models.UserPermissionDeny(
                    user_id=self.accounts[name], permission_id=permission_id, workspace_id=workspace_id
                )
            )
            await s.commit()

    async def _drop_permission(self, permission_id: int) -> None:
        async with self.Session() as s:
            await s.execute(sa.delete(models.Permission).where(models.Permission.id == permission_id))
            await s.commit()

    async def test_who_may_not_register_is_not_told(self) -> None:
        everywhere, here, elsewhere, *_members = await self.people(
            "denied everywhere", "denied here", "denied elsewhere", "member denied everywhere", "member denied here"
        )
        await self.played_tournament(everywhere, here, elsewhere)
        for name, workspace_id in (
            ("denied everywhere", None),
            ("member denied everywhere", None),
            ("denied here", self.workspace_id),
            ("member denied here", self.workspace_id),
            ("denied elsewhere", self.elsewhere),
        ):
            await self.deny(name, workspace_id)

        await self.open()

        self.assertEqual({"denied elsewhere": [INVITE]}, await self.heard())

    async def test_an_unverified_community_reaches_only_its_own_people(self) -> None:
        """Anybody can create a community and a tournament: that must not ring the bell of every player of the game."""
        await self.change(models.Workspace, self.workspace_id, verification_status="unverified")
        (roster, _member) = await self.people("roster", "member")
        (neighbour,) = await self.people("neighbour", workspace_id=self.elsewhere)
        await self.played_tournament(roster)
        await self.played_tournament(neighbour, workspace_id=self.elsewhere)

        await self.open()
        self.assertEqual({"roster": [INVITE], "member": [BELL]}, await self.heard())

        for tier in ("verified", "trusted"):
            await self.change(models.Workspace, self.workspace_id, verification_status=tier)
            await self.open()
            self.assertEqual({"roster": [INVITE], "member": [BELL], "neighbour": [BELL]}, await self.heard())

    async def asked(self, *names: str, on: bool = True) -> None:
        """Each of ``names`` switched "tell me about tournaments"; one not seen before only signed in: no player."""
        async with self.Session() as s:
            for name in names:
                if name not in self.accounts:
                    account = models.AuthUser(email=f"{self.tag}-{name}@example.test", username=f"{self.tag}-{name}")
                    s.add(account)
                    await s.flush()
                    self.accounts[name] = account.id
                await NotificationPreferenceRepository().merge_discord_dm(
                    s, auth_user_id=self.accounts[name], changes={}, tournament_news=on
                )
            await s.commit()

    async def test_who_asked_is_invited_once_and_not_told_they_played_here(self) -> None:
        roster, _member, registered, denied = await self.people("roster", "member", "registered", "denied")
        await self.people("inactive", active=False)
        await self.people("silent", workspace_id=self.elsewhere)
        await self.played_tournament(roster)
        await self.register(registered)
        await self.deny("denied", None)
        await self.asked("signed in", "roster", "member", "registered", "denied", "inactive")
        await self.asked("took it back")
        await self.asked("took it back", on=False)

        await self.open()
        await self.open()

        self.assertEqual({name: [INVITE] for name in ("signed in", "roster", "member")}, await self.heard())
        reasons = {name: (await self.rows(name))[0].payload_json.get("asked") for name in await self.heard()}
        self.assertEqual({"signed in": True, "roster": None, "member": True}, reasons)

        day_2 = await self.node("registration", "open", name="Day 2")
        await self.open(day_2)
        self.assertEqual([INVITE, BELL], (await self.heard())["signed in"])

    async def test_asking_after_the_bell_rang_is_not_told_of_the_same_intake_again(self) -> None:
        await self.people("member")
        await self.open()
        await self.asked("member")

        await self.open()
        self.assertEqual({"member": [BELL]}, await self.heard())

        await self.open(await self.node("registration", "open", name="Day 2"))
        self.assertEqual({"member": [BELL, INVITE]}, await self.heard())

    async def test_who_asked_hears_of_no_unverified_or_hidden_community(self) -> None:
        await self.asked("signed in")
        for model, row_id, change, back in (
            (
                models.Workspace,
                self.workspace_id,
                {"verification_status": "unverified"},
                {"verification_status": "verified"},
            ),
            (models.Workspace, self.workspace_id, {"is_hidden": True}, {"is_hidden": False}),
            (models.Tournament, self.tournament_id, {"is_hidden": True}, {"is_hidden": False}),
        ):
            await self.change(model, row_id, **change)
            await self.open()
            self.assertEqual({}, await self.heard(), change)
            await self.change(model, row_id, **back)

        await self.open()
        self.assertEqual({"signed in": [INVITE]}, await self.heard())

    async def test_an_unverified_communitys_member_who_asked_gets_the_bell_alone(self) -> None:
        """The switch is for verified communities, so here it makes no Discord message out of the bell's."""
        await self.change(models.Workspace, self.workspace_id, verification_status="unverified")
        (roster, _member) = await self.people("roster", "member")
        await self.played_tournament(roster)
        await self.asked("roster", "member")

        await self.open()

        self.assertEqual({"roster": [INVITE], "member": [BELL]}, await self.heard())

    async def test_an_invitation_asked_for_reaches_discord_until_it_is_taken_back(self) -> None:
        await self.asked("signed in")
        await self.open()
        (invite,) = await self.rows("signed in")
        message = models.DiscordMessage(target=await self.link_discord("signed in"), notification_id=invite.id)

        async with self.Session() as s:
            self.assertIsNone(await waited_too_long(s, message))
        await self.asked("signed in", on=False)
        async with self.Session() as s:
            self.assertEqual("skipped_pref_off", await waited_too_long(s, message))

    async def test_what_the_rows_and_the_channel_post_say(self) -> None:
        (roster, _newcomer) = await self.people("roster", "newcomer")
        await self.played_tournament(roster)
        closes_at = NOW + days(2)
        async with self.Session() as s:
            s.add(
                models.FlowNodeSchedule(
                    node_id=self.node_id, phase="open", starts_at=NOW - timedelta(hours=1), ends_at=closes_at
                )
            )
            await s.commit()

        await self.open()

        ((invite,), (bell,), (post,)) = await self.rows("roster"), await self.rows("newcomer"), await self.posts()
        self.assertEqual((f"tournament:{self.tournament_id}", self.workspace_id), _key_and_source(invite))
        self.assertEqual((f"flow_node:{self.node_id}", self.workspace_id), _key_and_source(bell))
        self.assertEqual(f"flow_node:{self.node_id}", post["dedupe_key"])
        channel = {
            "tournament_id": self.tournament_id,
            "tournament_name": self.tag,
            "registration_node_id": self.node_id,
        }
        personal = {**channel, "workspace_id": self.workspace_id, "workspace_name": self.tag}
        for payload, expected in (
            (invite.payload_json, personal),
            (bell.payload_json, personal),
            (post["payload"], channel),
        ):
            self.assertEqual(closes_at, datetime.fromisoformat(payload.pop("closes_at")))
            self.assertEqual(expected, payload)

    async def test_a_second_intake_is_bell_news_to_the_invited_and_a_reopened_one_to_nobody(self) -> None:
        (roster, _newcomer) = await self.people("roster", "newcomer")
        await self.played_tournament(roster)
        await self.open()
        await self.open()
        self.assertEqual({"roster": [INVITE], "newcomer": [BELL]}, await self.heard())

        day_2 = await self.node("registration", "open", name="Day 2")
        await self.open(day_2)
        await self.open(day_2)
        await self.open()

        self.assertEqual({"roster": [INVITE, BELL], "newcomer": [BELL, BELL]}, await self.heard())
        self.assertEqual("Day 2", (await self.rows("roster"))[1].payload_json["node_name"])

    async def test_a_window_that_has_not_started_tells_nobody(self) -> None:
        """A manual move ahead of the schedule leaves the sign-up button refusing; inviting people to it is worse than
        silence."""
        (roster,) = await self.people("roster")
        await self.played_tournament(roster)
        async with self.Session() as s:
            s.add(models.FlowNodeSchedule(node_id=self.node_id, phase="open", starts_at=NOW + days(1)))
            await s.commit()

        await self.open()

        self.assertEqual(({}, []), (await self.heard(), await self.posts()))

    async def test_late_registration_promises_no_closing_time(self) -> None:
        await self.people("newcomer")
        await self.change(models.FlowNode, self.node_id, config={"allow_late_registration": True})
        async with self.Session() as s:
            s.add(
                models.FlowNodeSchedule(
                    node_id=self.node_id, phase="open", starts_at=NOW - days(3), ends_at=NOW - days(1)
                )
            )
            await s.commit()

        await self.open()

        self.assertNotIn("closes_at", (await self.rows("newcomer"))[0].payload_json)

    async def test_a_hidden_tournament_or_community_writes_to_nobody(self) -> None:
        (roster, _newcomer) = await self.people("roster", "newcomer")
        await self.played_tournament(roster)

        await self.change(models.Workspace, self.workspace_id, is_hidden=True)
        await self.open()
        # The community's own channel is not public news: it hears of its tournaments as before.
        self.assertEqual(({}, 1), (await self.heard(), len(await self.posts())))

        await self.change(models.Workspace, self.workspace_id, is_hidden=False)
        await self.change(models.Tournament, self.tournament_id, is_hidden=True)
        await self.open()
        self.assertEqual(({}, 1), (await self.heard(), len(await self.posts())))

    async def test_muted_channel_posts_leave_the_personal_rows(self) -> None:
        await self.people("newcomer")
        await self.change(models.Tournament, self.tournament_id, discord_broadcasts_enabled=False)

        await self.open()

        self.assertEqual(({"newcomer": [BELL]}, []), (await self.heard(), await self.posts()))


def _key_and_source(row: models.Notification) -> tuple[str | None, int | None]:
    return row.dedupe_key, row.source_workspace_id
