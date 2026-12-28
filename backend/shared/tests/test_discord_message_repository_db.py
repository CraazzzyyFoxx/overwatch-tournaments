"""The bot's guarded writes against real Postgres: ``discord_message`` and the rescan cursor.

Two processes move one ``discord_message`` row (the publisher marks it
``deleting`` while the bot may be mid-send), so every transition is an
``UPDATE ... WHERE status IN``; these pin which moves apply. A channel's rescan
cursor is guarded the same way, so a slow history walk never drags it back.
Each test runs in one never-committed transaction, so nothing outlives it.
Needs the test Postgres.
"""

from __future__ import annotations

import asyncio
import itertools
import os
import sys
from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared import models
from shared.messaging.outbox import (
    OUTBOX_OLDEST_PENDING_AGE_SECONDS,
    enqueue_outbox_event,
    publish_pending_outbox_events,
)
from shared.repository.discord_message import DiscordMessageRepository
from shared.repository.support import DiscordChannelRepository
from shared.schemas.events import DiscordCommandEvent
from shared.testing import create_test_async_engine
from shared.testing.db import ensure_test_postgres

_TAG = itertools.count()
STATUSES = ("pending", "posted", "failed", "deleting", "deleted")


class DiscordMessageRepositoryTests(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        self.repo = DiscordMessageRepository()
        # No foreign keys on the table: a negative workspace id cannot collide with a real one.
        self.workspace_id = -(os.getpid() * 1000 + next(_TAG))
        self.subject = f"mix:{self.workspace_id}"

    async def asyncTearDown(self) -> None:
        await self.engine.dispose()

    async def _claim(self, s: AsyncSession, **overrides) -> int | None:
        values = {
            "channel": "discord_channel",
            "target": "555",
            "subject": self.subject,
            "slot": "signup",
            "kind": "mix.signup",
            "workspace_id": self.workspace_id,
        }
        values.update(overrides)
        return await self.repo.claim(s, **values)

    async def _in_status(self, s: AsyncSession, status: str, **overrides) -> int:
        row_id = await self._claim(s, **overrides)
        assert row_id is not None
        moves = {
            "posted": lambda: self.repo.mark_posted(s, row_id, discord_channel_id=1, discord_message_id=2),
            "failed": lambda: self.repo.mark_failed(s, row_id, error="refused"),
            "deleting": lambda: self.repo.mark_deleting(s, row_id),
            "deleted": lambda: self.repo.mark_deleted(s, row_id),
        }
        if status != "pending":
            assert await moves[status]()
        return row_id

    async def _row(self, s: AsyncSession, row_id: int) -> models.DiscordMessage:
        return await s.scalar(
            sa.select(models.DiscordMessage)
            .where(models.DiscordMessage.id == row_id)
            .execution_options(populate_existing=True)
        )

    async def test_a_dedupe_key_is_claimed_once_per_destination(self) -> None:
        async with self.Session() as s:
            first = await self._claim(s, dedupe_key="n:1", payload_json={"tournament_id": 3})
            again = await self._claim(s, dedupe_key="n:1")
            elsewhere = await self._claim(s, dedupe_key="n:1", target="777")

            self.assertIsInstance(first, int)
            self.assertIsNone(again)
            self.assertIsInstance(elsewhere, int)
            row = await self._row(s, first)
            self.assertEqual((row.status, row.payload_json, row.card_json), ("pending", {"tournament_id": 3}, None))

    async def test_without_a_dedupe_key_every_claim_is_a_new_message(self) -> None:
        async with self.Session() as s:
            first, second = await self._claim(s), await self._claim(s)
        self.assertIsNotNone(first)
        self.assertIsNotNone(second)
        self.assertNotEqual(first, second)

    async def test_mark_posted_applies_only_from_pending(self) -> None:
        async with self.Session() as s:
            posted = await self._in_status(s, "pending")
            self.assertTrue(await self.repo.mark_posted(s, posted, discord_channel_id=10, discord_message_id=20))
            row = await self._row(s, posted)
            self.assertEqual((row.status, row.discord_channel_id, row.message_id), ("posted", 10, 20))
            self.assertFalse(await self.repo.mark_posted(s, posted, discord_channel_id=11, discord_message_id=21))
            self.assertEqual((await self._row(s, posted)).message_id, 20)

            # A delete reached the row while the bot was inside ``channel.send``.
            raced = await self._in_status(s, "deleting")
            self.assertFalse(await self.repo.mark_posted(s, raced, discord_channel_id=10, discord_message_id=20))
            self.assertEqual((await self._row(s, raced)).status, "deleting")

    async def test_mark_failed_never_overwrites_a_later_state(self) -> None:
        async with self.Session() as s:
            pending = await self._in_status(s, "pending")
            self.assertTrue(await self.repo.mark_failed(s, pending, error="x" * 600))
            row = await self._row(s, pending)
            self.assertEqual((row.status, len(row.error)), ("failed", 500))

            for status in ("posted", "deleting", "deleted"):
                row_id = await self._in_status(s, status)
                self.assertFalse(await self.repo.mark_failed(s, row_id, error="late"), status)
                self.assertEqual((await self._row(s, row_id)).status, status)

    async def test_mark_deleting_applies_only_to_live_rows(self) -> None:
        async with self.Session() as s:
            for status in STATUSES:
                row_id = await self._in_status(s, status)
                live = status in ("pending", "posted")
                self.assertEqual(await self.repo.mark_deleting(s, row_id), live, status)
                self.assertEqual((await self._row(s, row_id)).status, "deleting" if live else status)

    async def test_mark_deleted_closes_everything_but_a_deleted_row(self) -> None:
        async with self.Session() as s:
            for status in STATUSES:
                row_id = await self._in_status(s, status)
                self.assertEqual(await self.repo.mark_deleted(s, row_id), status != "deleted", status)
                self.assertEqual((await self._row(s, row_id)).status, "deleted")

    async def test_set_card_only_on_live_rows(self) -> None:
        card = {"text": "### Mix"}
        async with self.Session() as s:
            for status in STATUSES:
                row_id = await self._in_status(s, status)
                live = status in ("pending", "posted")
                self.assertEqual(await self.repo.set_card(s, row_id, card), live, status)
                row = await self._row(s, row_id)
                self.assertEqual((row.status, row.card_json), (status, card if live else None))

    async def test_subject_reads_are_oldest_first_and_filtered(self) -> None:
        async with self.Session() as s:
            signup = await self._in_status(s, "posted")
            lineup = await self._in_status(s, "pending", slot="lineup:0:1")
            gone = await self._in_status(s, "deleted")
            later = await self._in_status(s, "pending")
            other_mix = await self._in_status(s, "pending", subject=f"{self.subject}0")
            await self._in_status(s, "pending", subject=f"notification:{self.workspace_id}")
            elsewhere = self.workspace_id - 1
            await self._in_status(s, "pending", workspace_id=elsewhere, subject=f"mix:{elsewhere}")

            def ids(rows):
                return [row.id for row in rows]

            self.assertEqual(ids(await self.repo.for_subject(s, self.subject)), [signup, lineup, gone, later])
            self.assertEqual(ids(await self.repo.for_subject(s, self.subject, slot="signup")), [signup, gone, later])
            self.assertEqual(
                ids(await self.repo.for_subject(s, self.subject, statuses=("pending", "posted"))),
                [signup, lineup, later],
            )
            self.assertEqual(
                ids(await self.repo.live_for_workspace(s, self.workspace_id, subject_prefix="mix:", slot="signup")),
                [signup, later, other_mix],
            )

    async def test_invitations_come_oldest_first_and_after_every_other_dm(self) -> None:
        now = datetime.now(UTC)
        # Rows another test left committed are older than this; only a message postponed past it counts as waiting.
        later, since = now + timedelta(hours=2), now + timedelta(hours=1)
        kind = f"invite{self.workspace_id}"
        dm = {"channel": "discord_dm", "target": "1", "slot": "dm"}
        async with self.Session() as s:
            sent = await self._in_status(s, "posted", kind=kind, dedupe_key="n:0", **dm)
            first = await self._claim(s, kind=kind, dedupe_key="n:1", **dm)
            second = await self._claim(s, kind=kind, dedupe_key="n:2", **dm)
            # The same kind without a key was asked for by its reader: it goes by command, ahead of the others.
            asked = await self._claim(s, kind=kind, **dm)

            async def following(waiting_since: datetime = since, at: datetime = later) -> int | None:
                row = await self.repo.next_invitation(s, kind=kind, now=at, waiting_since=waiting_since)
                return row and row.id

            self.assertEqual(await following(), first)
            self.assertIsNone(await following(now - timedelta(minutes=5)))

            self.assertTrue(await self.repo.postpone(s, asked, since=None, until=later, reason="too fast"))
            # A second delivery of the same command read the row before that.
            self.assertFalse(await self.repo.postpone(s, asked, since=None, until=since, reason="too fast"))
            self.assertIsNone(await following())
            row = await self._row(s, asked)
            self.assertEqual((row.status, row.error, row.updated_at), ("pending", "too fast", later))
            self.assertTrue(await self.repo.mark_posted(s, asked, discord_channel_id=1, discord_message_id=2))
            self.assertEqual(await following(), first)

            # Given up on, yet Discord has the bot wait: that holds the next one for as long.
            await self.repo.mark_failed(s, first, error="refused", hold_until=later)
            self.assertIsNone(await following(at=later - timedelta(seconds=1)))
            self.assertEqual(await following(), second)
            # Put off itself: it holds the run until its own moment and is the first after it.
            self.assertTrue(await self.repo.postpone(s, second, since=None, until=later, reason="too fast", refusals=2))
            self.assertEqual((await self._row(s, second)).card_json, {"refusals": 2})
            self.assertIsNone(await following(at=later - timedelta(seconds=1)))
            self.assertEqual(await following(), second)
            posted_at = (await self._row(s, sent)).updated_at
            self.assertFalse(await self.repo.postpone(s, sent, since=posted_at, until=later, reason="late"))

    async def test_a_command_queued_for_later_is_not_an_old_backlog(self) -> None:
        """The ``OutboxBacklogOld`` alert reads this gauge: blind to a real backlog, or false on every postponed DM."""
        now = datetime.now(UTC)
        async with self.Session() as s:

            async def backlog_days() -> float:
                await publish_pending_outbox_events(s, None, limit=0, commit=False)
                return OUTBOX_OLDEST_PENDING_AGE_SECONDS._value.get() / 86400

            async def add(days_ago: int, status: str, due: datetime) -> None:
                command = DiscordCommandEvent(action="send", message_ref=1)
                row = await enqueue_outbox_event(s, command, exchange="", routing_key="discord_commands")
                row.created_at, row.status, row.next_attempt_at = now - timedelta(days=days_ago), status, due
                await s.flush()

            later = now + timedelta(minutes=10)
            await add(4000, "pending", later)
            self.assertLess(await backlog_days(), 1000)
            await add(2000, "failed", later)
            self.assertAlmostEqual(await backlog_days(), 2000, delta=1)
            await add(3000, "pending", now - timedelta(days=3000))
            self.assertAlmostEqual(await backlog_days(), 3000, delta=1)

    async def test_the_channel_rescan_cursor_only_moves_forward(self) -> None:
        channels = DiscordChannelRepository()
        tag = f"dmr{self.workspace_id}"
        async with self.Session() as s:
            workspace = models.Workspace(slug=tag, name=tag)
            s.add(workspace)
            await s.flush()
            tournament = models.Tournament(workspace_id=workspace.id, name=tag, slug=tag)
            s.add(tournament)
            await s.flush()
            channel_id = self.workspace_id  # negative: cannot collide with a real snowflake
            s.add(models.TournamentDiscordChannel(tournament_id=tournament.id, channel_id=channel_id))
            await s.flush()

            def cursor():
                return s.scalar(
                    sa.select(models.TournamentDiscordChannel.last_scanned_message_id).where(
                        models.TournamentDiscordChannel.channel_id == channel_id
                    )
                )

            self.assertTrue(await channels.set_last_scanned(s, channel_id, 100))
            self.assertFalse(await channels.set_last_scanned(s, channel_id, 50))
            self.assertFalse(await channels.set_last_scanned(s, channel_id, 100))
            self.assertEqual(await cursor(), 100)
            self.assertTrue(await channels.set_last_scanned(s, channel_id, 200))
            self.assertEqual(await cursor(), 200)
            self.assertFalse(await channels.set_last_scanned(s, channel_id - 1, 300))
