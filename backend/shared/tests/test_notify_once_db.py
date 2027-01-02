"""``uq_notification_dedupe`` on the real Postgres: racing writers of one event."""

from __future__ import annotations

import asyncio
import itertools
import os
import sys
from unittest import IsolatedAsyncioTestCase

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared import models
from shared.services.notifications import PersonalNotification, notify, notify_users
from shared.testing import create_test_async_engine
from shared.testing.db import ensure_test_postgres

_TAG = itertools.count(1)
_PAYLOAD = {"tournament_id": 3, "tournament_name": "Cup"}


class OnceTests(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        # No foreign keys on the table: a negative account cannot collide with a real one.
        self.account = -(os.getpid() * 1000 + next(_TAG))
        self.key = f"test:{self.account}"

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            ids = list(await s.scalars(sa.select(models.Notification.id).where(self._mine())))
            await s.execute(sa.delete(models.EventOutbox).where(self._delivery_of(ids)))
            await s.execute(sa.delete(models.Notification).where(self._mine()))
            await s.commit()
        await self.engine.dispose()

    def _mine(self) -> sa.ColumnElement[bool]:
        return models.Notification.dedupe_key == self.key

    @staticmethod
    def _delivery_of(ids: list[int]) -> sa.ColumnElement[bool]:
        return sa.and_(
            models.EventOutbox.routing_key == "notification.created",
            models.EventOutbox.payload_json["notification_id"].as_string().in_([str(row_id) for row_id in ids]),
        )

    async def _notify(self, session: AsyncSession, **overrides) -> models.Notification:
        call = {"kind": "check_in.opened", "recipient_auth_user_id": self.account, **overrides}
        return await notify(session, payload=_PAYLOAD, dedupe_key=self.key, **call)

    async def _fan_out(self, session: AsyncSession, *accounts: int) -> list[models.Notification]:
        rows = [PersonalNotification(account, _PAYLOAD, self.key) for account in accounts]
        return await notify_users(session, kind="check_in.opened", notifications=rows)

    async def _written(self) -> tuple[int, int]:
        """``(rows, delivery events)`` of this test's event."""
        async with self.Session() as s:
            ids = list(await s.scalars(sa.select(models.Notification.id).where(self._mine())))
            delivered = await s.scalar(
                sa.select(sa.func.count()).select_from(models.EventOutbox).where(self._delivery_of(ids))
            )
            return len(ids), delivered or 0

    async def _race(self, first, second) -> tuple[object, object]:
        """``second`` runs into the row ``first`` has written but not committed, and waits for it."""
        async with self.Session() as one, self.Session() as two:
            ours = await first(one)
            other = asyncio.create_task(second(two))
            done, _ = await asyncio.wait({other}, timeout=0.3)
            self.assertFalse(done, "the second writer did not meet the first one's row")
            await one.commit()
            theirs = await other
            await two.commit()
        return ours, theirs

    async def test_the_loser_of_a_race_gets_the_winners_row_and_sends_nothing(self) -> None:
        ours, theirs = await self._race(self._notify, self._notify)
        self.assertEqual(ours.id, theirs.id)
        self.assertEqual((1, 1), await self._written())

    async def test_a_fan_out_that_loses_a_race_writes_only_the_rest(self) -> None:
        other = self.account - 1_000_000
        _ours, theirs = await self._race(
            lambda s: self._fan_out(s, self.account), lambda s: self._fan_out(s, self.account, other)
        )
        self.assertEqual([other], [row.recipient_auth_user_id for row in theirs])
        self.assertEqual((2, 2), await self._written())

    async def test_a_repeat_writes_nothing(self) -> None:
        for _ in range(2):
            async with self.Session() as s:
                await self._notify(s)
                await self._fan_out(s, self.account, self.account)
                await s.commit()
        self.assertEqual((1, 1), await self._written())

    async def test_a_community_is_told_once_and_two_communities_each_once(self) -> None:
        for workspace_id in (self.account, self.account, self.account - 1_000_000):
            async with self.Session() as s:
                await self._notify(
                    s,
                    kind="registration.opened",
                    audience="workspace",
                    recipient_auth_user_id=None,
                    workspace_id=workspace_id,
                )
                await s.commit()
        self.assertEqual((2, 0), await self._written())
