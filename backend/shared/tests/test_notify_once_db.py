"""``uq_notification_dedupe`` on the real Postgres: racing writers of one event, and the migration that cleans up for it."""

from __future__ import annotations

import asyncio
import importlib.util
import itertools
import os
import sys
from collections.abc import Callable
from pathlib import Path
from unittest import IsolatedAsyncioTestCase, TestCase

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.pool import NullPool

from shared import models
from shared.services.notifications import PersonalNotification, notify, notify_users
from shared.testing import create_test_async_engine
from shared.testing.db import _admin_connect, _drop_database, ensure_test_postgres, postgres_psycopg_url

_TAG = itertools.count(1)
_PAYLOAD = {"tournament_id": 3, "tournament_name": "Cup"}
_MIGRATION = Path(__file__).resolve().parents[2] / "migrations/versions/remind02_notification_once.py"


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


class MigrationTests(TestCase):
    """``remind02`` on a database of its own: it commits as it goes, and rebuilds the index the other tests rely on."""

    def setUp(self) -> None:
        ensure_test_postgres()
        spec = importlib.util.spec_from_file_location("remind02", _MIGRATION)
        assert spec is not None and spec.loader is not None
        self.migration = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.migration)
        name = f"remind02_{os.getpid()}_{next(_TAG)}"
        with _admin_connect() as admin:
            admin.execute(f"CREATE DATABASE {name}")
        self.addCleanup(_drop_database, name)
        url = sa.make_url(postgres_psycopg_url()).set(database=name)
        # The migration's connection, and the site that goes on writing beside it.
        self.engine, self.site = (sa.create_engine(url, poolclass=NullPool) for _ in range(2))
        for table in (models.Notification.__table__, models.NotificationRead.__table__):
            table.create(self.engine)
        self.migrate(self.migration.downgrade)

    def migrate(self, step: Callable[[], None]) -> None:
        with self.engine.connect() as connection:
            context = MigrationContext.configure(connection)
            with context.begin_transaction(), Operations.context(context):
                step()

    def add(self, dedupe_key: str | None = "k", recipient: int = 1, *, read_by: tuple[int, ...] = ()) -> int:
        with self.site.begin() as connection:
            row_id = connection.execute(
                sa.insert(models.Notification)
                .values(
                    audience="user",
                    recipient_auth_user_id=recipient,
                    kind="check_in.opened",
                    dedupe_key=dedupe_key,
                    payload_json={},
                )
                .returning(models.Notification.id)
            ).scalar_one()
            for reader in read_by:
                connection.execute(
                    sa.insert(models.NotificationRead).values(auth_user_id=reader, notification_id=row_id)
                )
            return row_id

    def rows(self) -> list[int]:
        with self.site.connect() as connection:
            return list(connection.scalars(sa.select(models.Notification.id).order_by(models.Notification.id)))

    def indexes(self) -> dict[str, bool]:
        """The two dedupe indexes that exist, and whether each is valid."""
        with self.site.connect() as connection:
            found = connection.execute(
                sa.text(
                    "SELECT relname, indisvalid FROM pg_index JOIN pg_class ON pg_class.oid = indexrelid "
                    "WHERE relname IN ('uq_notification_dedupe', 'ix_notification_dedupe')"
                )
            )
            return dict(found.all())

    def add_before_builds(self, *builds: int) -> list[int]:
        """Another duplicate, right before each of these builds (1-based) of the unique index; the builds so far."""
        started: list[int] = []

        def before(conn, cursor, statement, *args) -> None:  # noqa: ANN001, ANN002
            if statement.startswith("CREATE UNIQUE INDEX"):
                started.append(len(started) + 1)
                if started[-1] in builds:
                    self.add()

        sa.event.listen(self.engine, "before_cursor_execute", before)
        self.addCleanup(sa.event.remove, self.engine, "before_cursor_execute", before)
        return started

    def test_up_and_down_with_duplicates(self) -> None:
        self.assertEqual({"ix_notification_dedupe": True}, self.indexes())
        both = [self.add("both", read_by=(1,)), self.add("both", read_by=(1,))]
        one = [self.add("one"), self.add("one", read_by=(1,)), self.add("one", read_by=(1,))]
        none = [self.add("none"), self.add("none")]
        apart = [self.add(None), self.add(None), self.add("both", recipient=2)]
        with self.site.begin() as connection:
            connection.execute(
                sa.update(models.NotificationRead)
                .where(models.NotificationRead.notification_id == one[1])
                .values(deleted_at=sa.func.now())
            )

        self.migrate(self.migration.upgrade)

        kept = [both[0], one[0], none[0], *apart]
        self.assertEqual(kept, self.rows())
        mark = models.NotificationRead
        with self.site.connect() as connection:
            marks = connection.execute(sa.select(mark.notification_id, mark.deleted_at).order_by(mark.notification_id))
            self.assertEqual([(both[0], None), (one[0], None)], [tuple(row) for row in marks])
        self.assertEqual({"uq_notification_dedupe": True}, self.indexes())
        with self.assertRaises(sa.exc.IntegrityError):
            self.add("none")

        self.migrate(self.migration.downgrade)
        self.assertEqual({"ix_notification_dedupe": True}, self.indexes())
        self.add("none")
        self.assertEqual(len(kept) + 1, len(self.rows()))

    def test_a_duplicate_written_after_the_cleanup_is_cleaned_up_by_the_next_attempt(self) -> None:
        first = self.add()
        builds = self.add_before_builds(1)
        self.migrate(self.migration.upgrade)
        self.assertEqual([1, 2], builds)
        self.assertEqual([first], self.rows())
        self.assertEqual({"uq_notification_dedupe": True}, self.indexes())

    def test_it_gives_up_after_three_builds_and_a_rerun_completes(self) -> None:
        first = self.add()
        builds = self.add_before_builds(1, 2, 3)
        with self.assertRaisesRegex(RuntimeError, "run the migration again"):
            self.migrate(self.migration.upgrade)
        self.assertEqual([1, 2, 3], builds)
        # What an interrupted run leaves: the old index still serves, the new one is there and invalid.
        self.assertEqual({"ix_notification_dedupe": True, "uq_notification_dedupe": False}, self.indexes())
        self.migrate(self.migration.upgrade)
        self.assertEqual([first], self.rows())
        self.assertEqual({"uq_notification_dedupe": True}, self.indexes())
