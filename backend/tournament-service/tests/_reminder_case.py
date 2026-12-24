"""The tournament the reminders tick is tested on, against the real Postgres. Not a ``test_*`` module."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from src.services.notifications import reminders
from tests._encounter_layer import EncounterLayerCase

__all__ = ("NOW", "ReminderCase", "minutes")

#: 18:00 in Moscow, the community's default timezone.
NOW = datetime(2026, 12, 10, 15, tzinfo=UTC)


def minutes(count: float) -> timedelta:
    return timedelta(minutes=count)


def _raise(*args: object, **kwargs: object) -> None:
    raise  # noqa: PLE0704 -- called from the tick's ``except``: a broken step is the test's failure


class ReminderCase(EncounterLayerCase):
    """Teams ``t0``..``t3`` of one player each (``p0``..``p3``, with accounts), a published stage, a registration node
    in check-in and two outsiders, ``fan`` and ``guest``."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        # Once per test, not per tick: ticks run at the same time would restore each other's patch.
        loud = patch.object(reminders.logger, "exception", side_effect=_raise)
        loud.start()
        self.addCleanup(loud.stop)
        self.tag = f"remind-{self.tournament_id}"
        async with self.Session() as s:
            keys = ("p0", "p1", "p2", "p3", "fan", "guest")
            accounts = {
                key: models.AuthUser(email=f"{key}-{self.tag}@example.test", username=f"{key}-{self.tag}")
                for key in keys
            }
            s.add_all(accounts.values())
            await s.flush()
            self.accounts = {key: account.id for key, account in accounts.items()}
            players = [
                models.User(name=f"{self.tag}-p{index}#1", auth_user_id=self.accounts[f"p{index}"])
                for index in range(4)
            ]
            s.add_all(players)
            await s.flush()
            self.names = [player.name for player in players]
            self.players = [player.id for player in players]
            members = [models.WorkspaceMember(workspace_id=self.workspace_id, player_id=p.id) for p in players]
            s.add_all(members)
            await s.flush()
            self.members = [member.id for member in members]
            s.add_all(
                models.Player(
                    name=f"p{index}",
                    rank=3000,
                    tournament_id=self.tournament_id,
                    workspace_member_id=self.members[index],
                    team_id=self.teams[index],
                )
                for index in range(4)
            )
            node = models.FlowNode(
                tournament_id=self.tournament_id, kind="registration", name="R", status="check_in", config={}
            )
            s.add(node)
            await s.flush()
            self.node_id = node.id
            await s.execute(sa.update(models.Stage).where(models.Stage.id == self.stage_id).values(is_published=True))
            await s.commit()

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            await self._forget(s)
            await s.execute(
                sa.delete(models.RegistrationEntry).where(
                    models.RegistrationEntry.registration_node_id.in_(
                        sa.select(models.FlowNode.id).where(models.FlowNode.tournament_id == self.tournament_id)
                    )
                )
            )
            await s.execute(sa.delete(models.Workspace).where(models.Workspace.id == self.workspace_id))
            await s.execute(sa.delete(models.User).where(models.User.id.in_(self.players)))
            await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_(self.accounts.values())))
            await s.commit()
        await super().asyncTearDown()

    async def _forget(self, s) -> None:
        """Drop this community's notifications with their delivery events."""
        mine = models.Notification.source_workspace_id == self.workspace_id
        ids = [str(row_id) for row_id in await s.scalars(sa.select(models.Notification.id).where(mine))]
        await s.execute(
            sa.delete(models.EventOutbox).where(
                models.EventOutbox.routing_key == "notification.created",
                models.EventOutbox.payload_json["notification_id"].as_string().in_(ids),
            )
        )
        await s.execute(sa.delete(models.Notification).where(mine))

    async def tick(self, now: datetime = NOW) -> None:
        await reminders.run_reminders(self.Session, now=now)

    async def change(self, *statements: sa.Executable) -> None:
        async with self.Session() as s:
            for statement in statements:
                await s.execute(statement)
            await s.commit()

    async def set_tournament(self, **values: object) -> None:
        await self.change(
            sa.update(models.Tournament).where(models.Tournament.id == self.tournament_id).values(**values)
        )

    async def set_workspace(self, **values: object) -> None:
        await self.change(sa.update(models.Workspace).where(models.Workspace.id == self.workspace_id).values(**values))

    async def set_encounter(self, encounter_id: int, **values: object) -> None:
        await self.change(sa.update(models.Encounter).where(models.Encounter.id == encounter_id).values(**values))

    async def complete(self, encounter_id: int) -> None:
        await self.set_encounter(
            encounter_id,
            status=enums.EncounterStatus.COMPLETED,
            result_status=enums.EncounterResultStatus.CONFIRMED,
            result_source=enums.EncounterResultSource.IMPORT,
        )

    async def register(
        self, index: int, *, status: str = "approved", at: datetime = NOW, checked_in: bool = False, **columns: object
    ) -> int:
        """``p<index>``'s registration, reviewed ``at``; returns the entry's id."""
        async with self.Session() as s:
            registration = models.Registration(
                tournament_id=self.tournament_id, workspace_member_id=self.members[index], **columns
            )
            s.add(registration)
            await s.flush()
            entry = models.RegistrationEntry(
                registration_node_id=self.node_id,
                registration_id=registration.id,
                status=status,
                reviewed_at=at,
                checked_in=checked_in,
            )
            s.add(entry)
            await s.commit()
            return entry.id

    async def set_entry(self, entry_id: int, **values: object) -> None:
        await self.change(
            sa.update(models.RegistrationEntry).where(models.RegistrationEntry.id == entry_id).values(**values)
        )

    async def sent(self, kind: str) -> list[tuple[str, dict]]:
        """``(account, payload)`` of every ``kind`` row of this community, oldest first; each must have exactly one
        delivery event."""
        who = {account_id: key for key, account_id in self.accounts.items()}
        async with self.Session() as s:
            rows = (
                await s.scalars(
                    sa.select(models.Notification)
                    .where(
                        models.Notification.source_workspace_id == self.workspace_id, models.Notification.kind == kind
                    )
                    .order_by(models.Notification.id)
                )
            ).all()
            delivered = await s.scalars(
                sa.select(models.EventOutbox.payload_json["notification_id"].as_string()).where(
                    models.EventOutbox.routing_key == "notification.created"
                )
            )
            delivered = [row_id for row_id in delivered if row_id in {str(row.id) for row in rows}]
        self.assertEqual(sorted(str(row.id) for row in rows), sorted(delivered))
        return [(who[row.recipient_auth_user_id], row.payload_json) for row in rows]

    async def told(self, kind: str) -> list[str]:
        return sorted(account for account, _payload in await self.sent(kind))
