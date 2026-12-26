"""What a player is told when something went wrong with their entry, on the real Postgres: the organizer's reason
(whose it is, when it goes, who reads it) and the notice that the teams were formed without them."""

from __future__ import annotations

import asyncio
from typing import Any

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.core.enums import FlowNodeStatus
from src.services.flow.lifecycle import flow_node_service
from src.services.registration.lifecycle import lifecycle_service
from src.services.registration.service import registration_service
from tests._flow_case import FlowCase


class ReasonCase(FlowCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.accounts: dict[str, int] = {}
        self.members: dict[str, int] = {}
        self.addAsyncCleanup(self._drop_accounts)

    async def _drop_accounts(self) -> None:
        async with self.Session() as s:
            ids = list(self.accounts.values())
            await s.execute(sa.delete(models.User).where(models.User.auth_user_id.in_(ids)))
            await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_(ids)))
            await s.commit()

    async def entry(self, node_id: int, name: str, **fields: Any) -> int:
        """An entry of ``name`` (one account, one profile per tournament) in the node; the registration's id."""
        async with self.Session() as s:
            if name not in self.members:
                account = models.AuthUser(email=f"{self.tag}-{name}@example.test", username=f"{self.tag}_{name}")
                s.add(account)
                await s.flush()
                player = models.User(name=f"{self.tag}-{name}", auth_user_id=account.id)
                s.add(player)
                await s.flush()
                member = models.WorkspaceMember(workspace_id=self.workspace_id, player_id=player.id)
                s.add(member)
                await s.flush()
                self.accounts[name], self.members[name] = account.id, member.id
                s.add(models.Registration(tournament_id=self.tournament_id, workspace_member_id=member.id))
                await s.flush()
            registration_id = await s.scalar(
                sa.select(models.Registration.id).where(models.Registration.workspace_member_id == self.members[name])
            )
            s.add(models.RegistrationEntry(registration_node_id=node_id, registration_id=registration_id, **fields))
            await s.commit()
            return registration_id

    async def told(self, kind: str) -> list[tuple[str, dict[str, Any]]]:
        """``(name, payload)`` of every notification of the kind, oldest first."""
        names = {account: name for name, account in self.accounts.items()}
        async with self.Session() as s:
            rows = await s.scalars(
                sa.select(models.Notification)
                .where(models.Notification.source_workspace_id == self.workspace_id, models.Notification.kind == kind)
                .order_by(models.Notification.id)
            )
            return [(names[row.recipient_auth_user_id], row.payload_json) for row in rows]


class StatusReasonTests(ReasonCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.reg = await self.node("registration", "open")

    async def stored(self, registration_id: int) -> tuple[str, str | None]:
        async with self.Session() as s:
            entry = await lifecycle_service.get_entry(s, self.reg, registration_id)
            return entry.status, entry.status_reason

    async def edit(self, registration_id: int, status: str | None = None, reason: str | None = None) -> None:
        async with self.Session() as s:
            await lifecycle_service.update_registration_profile(
                s,
                registration_id,
                display_name=None,
                admin_notes=None,
                status_value=status,
                balancer_status_value=None,
                roles=None,
                status_reason=reason,
                entry=await lifecycle_service.get_entry(s, self.reg, registration_id),
            )

    async def test_a_rejection_carries_its_reason_to_the_player(self) -> None:
        registration_id = await self.entry(self.reg, "a")
        async with self.Session() as s:
            await lifecycle_service.reject_registration(
                s, self.reg, registration_id, reviewed_by=self.actor.id, reason="No rank"
            )
        self.assertEqual(("rejected", "No rank"), await self.stored(registration_id))
        ((name, payload),) = await self.told("registration.rejected")
        self.assertEqual(("a", "No rank"), (name, payload["reason"]))

        # A second organizer rejecting the same entry changes nothing: the reason stays, and nobody is told again.
        async with self.Session() as s:
            await lifecycle_service.reject_registration(s, self.reg, registration_id, reviewed_by=self.actor.id)
        self.assertEqual(("rejected", "No rank"), await self.stored(registration_id))
        self.assertEqual(1, len(await self.told("registration.rejected")))

    async def test_an_edit_waits_for_the_other_organizers_decision(self) -> None:
        registration_id = await self.entry(self.reg, "a", status="insufficient_data")
        async with self.Session() as s:
            entry = await lifecycle_service.get_entry(s, self.reg, registration_id)
            edit = asyncio.create_task(self.edit(registration_id, None, "Add your rank"))
            done, _ = await asyncio.wait({edit}, timeout=0.3)
            self.assertFalse(done, "the edit read the entry before the approval was written")
            await lifecycle_service.approve_registration(
                s, self.reg, registration_id, reviewed_by=self.actor.id, entry=entry
            )
        await edit
        self.assertEqual(("approved", None), await self.stored(registration_id))
        self.assertEqual([], await self.told("registration.incomplete"))

    async def test_a_player_withdrawing_drops_a_reason_written_meanwhile(self) -> None:
        registration_id = await self.entry(self.reg, "a", status="insufficient_data")
        async with self.Session() as s:
            entry = await registration_service.get_registration(s, self.reg, self.accounts["a"])
            await self.edit(registration_id, None, "Add your rank")
            await registration_service.withdraw_registration(s, entry)
        self.assertEqual(("withdrawn", None), await self.stored(registration_id))

    async def test_every_change_of_status_drops_the_reason(self) -> None:
        service = lifecycle_service

        async def withdraw_self(s: Any, _node: int, registration_id: int) -> None:
            entry = await service.get_entry(s, self.reg, registration_id)
            await registration_service.withdraw_registration(s, entry)

        async def approve(s: Any, node_id: int, registration_id: int) -> None:
            await service.approve_registration(s, node_id, registration_id, reviewed_by=self.actor.id)

        moves = {
            "approve": (approve, "approved"),
            "restore": (service.restore_registration, "approved"),
            "withdrawn by the organizer": (service.withdraw_registration, "withdrawn"),
            "withdrawn by the player": (withdraw_self, "withdrawn"),
            "reset": (lambda _s, _n, registration_id: self.edit(registration_id, "pending"), "pending"),
            "rejected without a reason": (
                lambda _s, _n, registration_id: self.edit(registration_id, "rejected"),
                "rejected",
            ),
        }
        for index, (name, (move, status)) in enumerate(moves.items()):
            with self.subTest(name):
                registration_id = await self.entry(
                    self.reg, f"p{index}", status="insufficient_data", status_reason="Add your rank"
                )
                async with self.Session() as s:
                    await move(s, self.reg, registration_id)
                self.assertEqual((status, None), await self.stored(registration_id))

    async def test_an_incomplete_entry_is_told_when_it_becomes_one_and_when_its_reason_changes(self) -> None:
        registration_id = await self.entry(self.reg, "a")
        steps = (
            (("insufficient_data", None), None),
            ((None, "Add your rank"), "Add your rank"),
            # The editor sends its whole form again: nothing changed.
            (("insufficient_data", "Add your rank"), "Add your rank"),
            (("insufficient_data", "Add your Discord"), "Add your Discord"),
            ((None, ""), None),
        )
        for (status, reason), kept in steps:
            await self.edit(registration_id, status, reason)
            self.assertEqual(("insufficient_data", kept), await self.stored(registration_id))
        self.assertEqual(
            [None, "Add your rank", "Add your Discord"],
            [payload.get("reason") for _name, payload in await self.told("registration.incomplete")],
        )

    async def test_a_status_that_takes_no_reason_ignores_one_and_tells_nobody(self) -> None:
        registration_id = await self.entry(self.reg, "a")
        await self.edit(registration_id, None, "Add your rank")
        self.assertEqual(("pending", None), await self.stored(registration_id))
        await self.edit(registration_id, "withdrawn", "Add your rank")
        self.assertEqual(("withdrawn", None), await self.stored(registration_id))
        self.assertEqual([], await self.told("registration.incomplete"))

    async def test_the_registrant_and_the_organizers_read_it_and_the_public_list_does_not(self) -> None:
        registration_id = await self.entry(self.reg, "a", status="rejected", status_reason="No rank")
        async with self.Session() as s:
            entry = await lifecycle_service.get_entry(s, self.reg, registration_id)
            own = await registration_service.build_own_read(s, entry, form=None)
            admin = await lifecycle_service.list_registration_reads(s, self.reg, workspace_id=self.workspace_id)
            public = await registration_service.build_public_registration_list(
                s, tournament_id=self.tournament_id, registration_node_id=self.reg
            )
        self.assertEqual("No rank", own.status_reason)
        self.assertEqual(["No rank"], [read.status_reason for read in admin.registrations])
        self.assertEqual([registration_id], [read.id for read in public.registrations])
        # The payload the gateway and Redis keep for every viewer.
        self.assertNotIn("No rank", public.model_dump_json())

    async def test_a_reason_a_bulk_write_left_behind_is_not_shown(self) -> None:
        registration_id = await self.entry(self.reg, "a", status="withdrawn", status_reason="No rank")
        async with self.Session() as s:
            entry = await lifecycle_service.get_entry(s, self.reg, registration_id)
            own = await registration_service.build_own_read(s, entry, form=None)
            admin = await lifecycle_service.list_registration_reads(s, self.reg, workspace_id=self.workspace_id)
        self.assertEqual([None, None], [own.status_reason, admin.registrations[0].status_reason])


class ReserveTests(ReasonCase):
    async def formation(self, *registrations: int) -> int:
        node_id = await self.node("formation", "forming", config={"mode": "manual"})
        for registration in registrations:
            await self.edge(registration, "participants", node_id, "players")
        return node_id

    async def team(self, formation: int, *names: str) -> None:
        async with self.Session() as s:
            team = models.Team(
                name="T", balancer_name="T", tournament_id=self.tournament_id, formation_node_id=formation
            )
            s.add(team)
            await s.flush()
            for name in names:
                s.add(
                    models.Player(
                        name=name,
                        tournament_id=self.tournament_id,
                        formation_node_id=formation,
                        workspace_member_id=self.members[name],
                        team_id=team.id,
                    )
                )
            await s.commit()

    async def move(self, node_id: int, target: FlowNodeStatus) -> None:
        async with self.Session() as s:
            await flow_node_service.transition(s, node_id, target, actor=self.actor)
            await s.commit()

    async def complete(self, formation: int) -> None:
        await self.move(formation, FlowNodeStatus.COMPLETED)

    async def reserve(self) -> list[str]:
        return sorted(name for name, _payload in await self.told("tournament.reserve"))

    async def test_whoever_is_left_out_is_told_once(self) -> None:
        reg = await self.node("registration", "closed", config={"check_in": True})
        await self.entry(reg, "left", status="approved", checked_in=True)
        await self.entry(reg, "seated", status="approved", checked_in=True)
        await self.entry(reg, "absent", status="approved")
        await self.entry(reg, "pending")
        formation = await self.formation(reg)
        await self.team(formation, "seated")

        await self.complete(formation)
        ((name, payload),) = await self.told("tournament.reserve")
        self.assertEqual("left", name)
        self.assertEqual(
            {"tournament_id": self.tournament_id, "tournament_name": self.tag, "registration_node_id": reg}, payload
        )

        await self.move(formation, FlowNodeStatus.FORMING)
        await self.complete(formation)
        self.assertEqual(["left"], await self.reserve())

    async def test_only_the_last_formation_of_the_registration_says_so(self) -> None:
        reg = await self.node("registration", "closed")
        await self.entry(reg, "left", status="approved")
        first, second = await self.formation(reg), await self.formation(reg)
        await self.team(first)
        await self.team(second)
        await self.complete(first)
        self.assertEqual([], await self.reserve())
        await self.complete(second)
        self.assertEqual(["left"], await self.reserve())

    async def test_a_team_of_another_day_is_a_team(self) -> None:
        one, two = await self.node("registration", "closed"), await self.node("registration", "closed")
        for reg in (one, two):
            await self.entry(reg, "a", status="approved")
        first, second = await self.formation(one), await self.formation(two)
        await self.team(first, "a")
        await self.team(second)
        await self.complete(second)
        self.assertEqual([], await self.reserve())

    async def test_nobody_is_told_of_a_hidden_tournament_whole_teams_or_individual_rounds(self) -> None:
        async def hide(value: bool) -> None:
            async with self.Session() as s:
                await s.execute(
                    sa.update(models.Tournament)
                    .where(models.Tournament.id == self.tournament_id)
                    .values(is_hidden=value)
                )
                await s.commit()

        async def run(config: dict[str, Any], name: str) -> None:
            reg = await self.node("registration", "closed", config=config)
            await self.entry(reg, name, status="approved")
            formation = await self.formation(reg)
            await self.team(formation)
            await self.complete(formation)

        await hide(True)
        await run({}, "hidden")
        await hide(False)
        await run({"intake": "team"}, "team")
        await self.stage(enums.StageType.INDIVIDUAL_SWISS)
        await run({}, "swiss")
        self.assertEqual([], await self.reserve())
