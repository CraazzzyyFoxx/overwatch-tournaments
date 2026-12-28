"""How messages leave when Discord limits the bot: the pace of invitations, and what "not now" does to any message.

Opening many DMs quickly gets a bot blocked from opening any, and the same bot sends the check-in reminders. So the
invitations of a tournament leave one per three seconds whatever else goes on, everything else goes ahead of them, and
a message Discord puts off is tried again later instead of being lost. The clock is the event loop's own, moved to the
next timer whenever nothing is left to do: ten minutes of sending take no time here.
"""

import asyncio
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, MagicMock, patch

# See test_member_roles_rpc.py: importing `src.*` pulls in the service Settings,
# which needs the env block conftest.py installs.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import discord  # noqa: E402

from shared.services.discord_messages import DM_CLOSED_ERROR  # noqa: E402
from src.rabbit.gateway import (  # noqa: E402
    INVITATION_INTERVAL_SECONDS,
    MAX_SEND_ATTEMPTS,
    OPEN_DM_TIMEOUT_SECONDS,
)
from tests.gateway_fakes import (  # noqa: E402
    FakeMessages,
    gateway,
    http_error,
    message,
    row,
    session_maker,
)


class FakeClockLoop(asyncio.SelectorEventLoop):
    """An event loop whose clock jumps to the next timer instead of waiting for it."""

    _skipped = 0.0

    def time(self) -> float:
        return super().time() + self._skipped

    def _run_once(self) -> None:
        if not self._ready and self._scheduled:
            self._skipped += max(0.0, self._scheduled[0].when() - self.time())
        super()._run_once()


class FakeDiscord:
    """Every user of Discord: records who was written to and when, one message per nonce, refusing on demand."""

    def __init__(self) -> None:
        self.sent: list[tuple[float, int]] = []
        self.attempts: list[tuple[float, int]] = []
        #: What the next attempts to write to a user are answered with, by user id; the last one stays.
        self.refusals: dict[int, list[Exception | None]] = {}
        #: Users whose DM is not open yet, and how long Discord takes to open it.
        self.opens_in: dict[int, float] = {}
        self._by_nonce: dict[int, MagicMock] = {}

    def bot(self) -> MagicMock:
        return MagicMock(wait_until_ready=AsyncMock(), get_user=self._user)

    def _user(self, user_id: int) -> SimpleNamespace:
        now = asyncio.get_running_loop().time

        async def create_dm() -> None:
            if wait := self.opens_in.get(user_id):
                await asyncio.sleep(wait)
                self.opens_in.pop(user_id, None)

        async def send(*, nonce: int, **_: object) -> MagicMock:
            self.attempts.append((now(), user_id))
            answers = self.refusals.get(user_id)
            if answers and (error := answers.pop(0) if len(answers) > 1 else answers[0]) is not None:
                raise error
            if nonce not in self._by_nonce:
                self.sent.append((now(), user_id))
                self._by_nonce[nonce] = MagicMock(id=9000 + nonce, channel=MagicMock(id=user_id))
            await asyncio.sleep(0.2)
            return self._by_nonce[nonce]

        return SimpleNamespace(create_dm=create_dm, send=send)

    def receivers(self) -> list[int]:
        return [user_id for _, user_id in self.sent]


def _invitation(row_id: int, **overrides):
    return row(
        id=row_id,
        channel="discord_dm",
        target=str(row_id),
        subject=f"notification:{row_id}",
        slot="dm",
        kind="registration.invite",
        dedupe_key=f"notification:{row_id}",
        notification_id=row_id,
        **overrides,
    )


def _urgent(row_id: int = 5000):
    return row(
        id=row_id,
        channel="discord_dm",
        target=str(row_id),
        subject="notification:1",
        slot="dm",
        kind="check_in.closing",
    )


def _command(row_id: int, attempt: int = 1) -> dict:
    return {"event_type": "discord_command", "action": "send", "message_ref": row_id, "attempt": attempt}


TOO_FAST = http_error(discord.HTTPException, 400, code=40003)
FLAGGED = http_error(discord.Forbidden, 403, code=20026)


class SendingTests(IsolatedAsyncioTestCase):
    loop_factory = FakeClockLoop

    async def asyncSetUp(self) -> None:
        self.discord = FakeDiscord()
        self.too_long = AsyncMock(return_value=None)
        self.now = asyncio.get_running_loop().time
        # The rows' clock keeps step with the loop's.
        epoch = datetime.now(UTC) - timedelta(seconds=self.now())
        self.utcnow = lambda: epoch + timedelta(seconds=self.now())
        for name, fake in (("waited_too_long", self.too_long), ("datetime", MagicMock(now=lambda _: self.utcnow()))):
            patcher = patch(f"src.rabbit.gateway.{name}", fake)
            patcher.start()
            self.addCleanup(patcher.stop)

    def start(self, rows: FakeMessages):
        """The bot over these rows: its command handler, its session and its invitation run."""
        maker = session_maker()
        handle, built = gateway(bot=self.discord.bot(), messages=rows, maker=maker)
        run = asyncio.create_task(built._send_invitations())
        self.addCleanup(run.cancel)
        return SimpleNamespace(handle=handle, gateway=built, session=maker.session, run=run)

    def outbox(self, bot) -> list:
        return [call.args[0] for call in bot.session.add.call_args_list]


class InvitationTests(SendingTests):
    async def test_two_communities_share_one_pace_of_three_seconds(self) -> None:
        rows = FakeMessages(*(_invitation(i, workspace_id=7 + i % 2) for i in range(1, 235)))
        self.start(rows)
        started = self.now()

        await asyncio.sleep(15 * 60)

        self.assertEqual(self.discord.receivers(), list(range(1, 235)))
        times = [at for at, _ in self.discord.sent]
        self.assertGreaterEqual(times[0] - started, INVITATION_INTERVAL_SECONDS)
        gaps = [later - earlier for earlier, later in zip(times, times[1:], strict=False)]
        self.assertGreaterEqual(min(gaps), INVITATION_INTERVAL_SECONDS)
        self.assertLess(times[-1] - started, 13 * 60)

    async def test_an_urgent_message_does_not_wait_for_the_run(self) -> None:
        rows = FakeMessages(*(_invitation(i) for i in range(1, 201)))
        bot = self.start(rows)
        await asyncio.sleep(100)
        rows.rows[5000] = _urgent()
        queued = self.now()

        await bot.handle(_command(5000), message())

        self.assertEqual(rows.rows[5000].status, "posted")
        self.assertLess(self.now() - queued, 1)
        await asyncio.sleep(20 * 60)
        self.assertEqual(len(self.discord.sent), 201)

    async def test_no_invitation_leaves_while_an_urgent_message_is_queued(self) -> None:
        rows = FakeMessages(_urgent(), *(_invitation(i) for i in range(1, 4)))
        bot = self.start(rows)

        await asyncio.sleep(60)
        self.assertEqual(self.discord.sent, [])

        await bot.handle(_command(5000), message())
        await asyncio.sleep(60)
        self.assertEqual(self.discord.receivers(), [5000, 1, 2, 3])

    async def test_a_rate_limited_invitation_holds_the_run_for_as_long_as_discord_says(self) -> None:
        self.discord.refusals[2] = [http_error(discord.HTTPException, 429, retry_after="240"), None]
        self.start(FakeMessages(*(_invitation(i) for i in range(1, 4))))

        await asyncio.sleep(10 * 60)

        self.assertEqual(self.discord.receivers(), [1, 2, 3])
        refused_at, retried_at = (at for at, user_id in self.discord.attempts if user_id == 2)
        self.assertGreaterEqual(retried_at - refused_at, 240)
        self.assertLess(retried_at - refused_at, 250)

    async def test_an_invitation_put_off_for_ever_is_given_up_and_the_run_goes_on(self) -> None:
        self.discord.refusals[1] = [FLAGGED]
        rows = FakeMessages(_invitation(1), _invitation(2))
        self.start(rows)

        await asyncio.sleep(2 * 60 * 60)

        self.assertEqual([user_id for _, user_id in self.discord.attempts], [1] * MAX_SEND_ATTEMPTS + [2])
        self.assertEqual((rows.rows[1].status, rows.rows[2].status), ("failed", "posted"))
        self.assertNotEqual(rows.rows[1].error, DM_CLOSED_ERROR)

    async def test_an_invitation_to_closed_dms_is_tried_once_and_holds_nobody(self) -> None:
        self.discord.refusals[1] = [http_error(discord.Forbidden, 403, code=50007)]
        rows = FakeMessages(_invitation(1), _invitation(2))
        self.start(rows)

        await asyncio.sleep(10)

        self.assertEqual([user_id for _, user_id in self.discord.attempts], [1, 2])
        self.assertEqual((rows.rows[1].status, rows.rows[1].error), ("failed", DM_CLOSED_ERROR))

    async def test_a_restart_loses_nobody_and_writes_to_nobody_twice(self) -> None:
        """Killed between Discord's answer and the row learning it: the row is sent again under the same nonce."""
        rows = FakeMessages(*(_invitation(i) for i in range(1, 11)))
        bot = self.start(rows)
        async with asyncio.timeout(60):
            while len(self.discord.sent) < 4:
                await asyncio.sleep(0.1)
        self.assertEqual(rows.rows[4].status, "pending")
        bot.run.cancel()

        self.start(rows)
        await asyncio.sleep(60)

        self.assertEqual(self.discord.receivers(), list(range(1, 11)))
        self.assertEqual({r.status for r in rows.rows.values()}, {"posted"})

    async def test_an_invitation_that_came_too_late_is_dropped(self) -> None:
        self.too_long.return_value = "skipped_invitation_over"
        rows = FakeMessages(_invitation(1))
        self.start(rows)

        await asyncio.sleep(10)

        self.assertEqual(self.discord.attempts, [])
        self.assertEqual((rows.rows[1].status, rows.rows[1].error), ("failed", "not sent: skipped_invitation_over"))

    async def test_a_restart_during_a_named_wait_does_not_shorten_it(self) -> None:
        self.discord.refusals[1] = [http_error(discord.HTTPException, 429, retry_after="600"), None]
        rows = FakeMessages(_invitation(1), _invitation(2))
        bot = self.start(rows)
        await asyncio.sleep(10)
        bot.run.cancel()

        self.start(rows)
        await asyncio.sleep(20 * 60)

        ((refused_at, _), (retried_at, _), _) = self.discord.attempts
        self.assertGreaterEqual(retried_at - refused_at, 600)
        self.assertEqual(self.discord.receivers(), [1, 2])

    async def test_restarts_do_not_give_an_invitation_more_attempts(self) -> None:
        self.discord.refusals[1] = [TOO_FAST]
        rows = FakeMessages(_invitation(1), _invitation(2))
        for refused in range(1, MAX_SEND_ATTEMPTS):
            bot = self.start(rows)
            async with asyncio.timeout(60 * 60):
                while len(self.discord.attempts) < refused:
                    await asyncio.sleep(1)
            bot.run.cancel()

        self.start(rows)
        await asyncio.sleep(2 * 60 * 60)

        self.assertEqual([user_id for _, user_id in self.discord.attempts], [1] * MAX_SEND_ATTEMPTS + [2])
        self.assertEqual((rows.rows[1].status, rows.rows[2].status), ("failed", "posted"))
        self.assertIn("text", rows.rows[2].card_json)

    async def test_the_wait_named_to_a_message_given_up_still_holds_the_next(self) -> None:
        self.discord.refusals[1] = [http_error(discord.HTTPException, 429, retry_after="600")]
        rows = FakeMessages(_invitation(1), _invitation(2))
        self.start(rows)

        await asyncio.sleep(2 * 60 * 60)

        *_, (given_up_at, first), (sent_at, second) = self.discord.attempts
        self.assertEqual((first, second, rows.rows[1].status), (1, 2, "failed"))
        self.assertGreaterEqual(sent_at - given_up_at, 600)

    async def test_refusals_of_a_dropped_invitation_do_not_count_against_the_next(self) -> None:
        """One put off four times and then no longer wanted: the next one still has all its attempts."""
        self.discord.refusals[1] = [TOO_FAST]
        self.discord.refusals[2] = [TOO_FAST, None]
        self.too_long.side_effect = lambda _, message: (
            "skipped_invitation_over"
            if message.id == 1 and len(self.discord.attempts) == MAX_SEND_ATTEMPTS - 1
            else None
        )
        rows = FakeMessages(_invitation(1), _invitation(2))
        self.start(rows)

        await asyncio.sleep(2 * 60 * 60)

        self.assertEqual((rows.rows[1].status, rows.rows[2].status), ("failed", "posted"))
        self.assertEqual([user_id for _, user_id in self.discord.attempts], [1] * (MAX_SEND_ATTEMPTS - 1) + [2, 2])

    async def test_a_command_for_an_invitation_does_not_jump_the_pace(self) -> None:
        """An app-service of the previous release still queues one for every invitation."""
        rows = FakeMessages(_invitation(1))
        bot = self.start(rows)
        msg = message()

        await bot.handle(_command(1), msg)

        self.assertEqual(self.discord.attempts, [])
        msg.ack.assert_awaited_once()
        await asyncio.sleep(10)
        self.assertEqual(self.discord.receivers(), [1])


class PutOffTests(SendingTests):
    """The messages that are not invitations: they come by ``discord_commands``."""

    async def test_too_fast_and_flagged_are_tried_again_through_the_outbox(self) -> None:
        for error in (TOO_FAST, FLAGGED):
            with self.subTest(error=str(error)):
                self.discord.refusals[5000] = [error]
                rows = FakeMessages(_urgent())
                bot, msg = self.start(rows), message()

                await bot.handle(_command(5000, attempt=2), msg)

                (queued,) = self.outbox(bot)
                self.assertEqual(queued.routing_key, "discord_commands")
                self.assertEqual((queued.payload_json["message_ref"], queued.payload_json["attempt"]), (5000, 3))
                self.assertAlmostEqual((queued.next_attempt_at - self.utcnow()).total_seconds(), 120, delta=5)
                self.assertEqual(rows.rows[5000].status, "pending")
                msg.ack.assert_awaited_once()

    async def test_the_wait_discord_names_is_the_wait_and_invitations_keep_it_too(self) -> None:
        self.discord.refusals[5000] = [http_error(discord.HTTPException, 429, retry_after="600"), None]
        rows = FakeMessages(_urgent())
        bot = self.start(rows)
        refused_at = self.now()

        await bot.handle(_command(5000), message())
        (queued,) = self.outbox(bot)
        self.assertAlmostEqual((queued.next_attempt_at - self.utcnow()).total_seconds(), 600, delta=5)

        rows.rows[5000].status = "failed"  # nothing urgent left: only the wait itself holds the invitation
        rows.rows[1] = _invitation(1)
        await asyncio.sleep(20 * 60)
        ((_, _), (invited_at, _)) = self.discord.attempts
        self.assertGreaterEqual(invited_at - refused_at, 600)

    async def test_a_command_redelivered_after_its_message_was_put_off_sends_nothing(self) -> None:
        """The bot died between the postponement and the ack: the original comes back, during the wait or after it."""
        self.discord.refusals[5000] = [TOO_FAST, None]
        rows = FakeMessages(_urgent())
        bot = self.start(rows)
        await bot.handle(_command(5000), message())
        (queued,) = self.outbox(bot)

        for wait in (0, 300):
            await asyncio.sleep(wait)
            again = message()
            await bot.handle(_command(5000), again)
            again.ack.assert_awaited_once()
        self.assertEqual(len(self.discord.attempts), 1)
        self.assertEqual(self.outbox(bot), [queued])

        await bot.handle(queued.payload_json, message())
        self.assertEqual(self.discord.receivers(), [5000])

    async def test_two_deliveries_refused_at_once_start_one_chain_of_retries(self) -> None:
        self.discord.opens_in[5000] = 300
        rows = FakeMessages(_urgent())
        bot = self.start(rows)

        await asyncio.gather(bot.handle(_command(5000), message()), bot.handle(_command(5000), message()))

        self.assertEqual(len(self.outbox(bot)), 1)

    async def test_a_message_deleted_while_discord_put_it_off_is_closed(self) -> None:
        """Its delete found nothing to remove and left the row to the send, which has no further attempt."""
        self.discord.opens_in[5000] = 300
        rows = FakeMessages(_urgent())
        bot = self.start(rows)
        sending = asyncio.create_task(bot.handle(_command(5000), message()))
        await asyncio.sleep(1)
        rows.rows[5000].status = "deleting"

        await sending

        self.assertEqual((rows.rows[5000].status, self.outbox(bot)), ("deleted", []))

    async def test_a_postponed_dm_is_asked_again_whether_it_still_may_go(self) -> None:
        """Ten minutes later that Discord account may be somebody else's."""
        self.discord.refusals[5000] = [TOO_FAST, None]
        urgent = _urgent()
        urgent.notification_id = 1
        rows = FakeMessages(urgent)
        bot, msg = self.start(rows), message()
        await bot.handle(_command(5000), message())
        self.too_long.assert_not_awaited()
        (queued,) = self.outbox(bot)
        self.too_long.return_value = "skipped_account_changed"

        await asyncio.sleep(120)
        await bot.handle(queued.payload_json, msg)

        self.assertEqual(self.discord.receivers(), [])
        self.assertEqual((urgent.status, urgent.error), ("failed", "not sent: skipped_account_changed"))
        msg.ack.assert_awaited_once()

    async def test_the_last_attempt_fails_the_message(self) -> None:
        self.discord.refusals[5000] = [TOO_FAST]
        rows = FakeMessages(_urgent())
        bot, msg = self.start(rows), message()

        await bot.handle(_command(5000, attempt=MAX_SEND_ATTEMPTS), msg)

        self.assertEqual(self.outbox(bot), [])
        self.assertEqual(rows.rows[5000].status, "failed")
        msg.reject.assert_awaited_once()

    async def test_a_dm_that_takes_minutes_to_open_frees_the_consumer_and_is_sent_later(self) -> None:
        """discord.py sleeps out the limit on opening DMs inside the call; the queue behind must not sleep with it."""
        self.discord.opens_in[5000] = 300
        rows = FakeMessages(_urgent())
        bot, msg = self.start(rows), message()
        bot.gateway.dms_limited("300")
        started = self.now()

        await bot.handle(_command(5000), msg)

        self.assertAlmostEqual(self.now() - started, OPEN_DM_TIMEOUT_SECONDS, delta=1)
        (queued,) = self.outbox(bot)
        self.assertAlmostEqual(
            (queued.next_attempt_at - self.utcnow()).total_seconds(), 300 - OPEN_DM_TIMEOUT_SECONDS, delta=5
        )
        msg.ack.assert_awaited_once()

        await asyncio.sleep(300)
        await bot.handle(queued.payload_json, message())
        self.assertEqual(self.discord.receivers(), [5000])
        self.assertEqual(rows.rows[5000].status, "posted")

    async def test_a_channel_post_is_put_off_too(self) -> None:
        channel = MagicMock(send=AsyncMock(side_effect=http_error(discord.HTTPException, 429, retry_after="90")))
        channel.guild.id = 999
        maker = session_maker()
        rows = FakeMessages(row())
        handle, _ = gateway(
            bot=self.discord.bot(),
            messages=rows,
            maker=maker,
            processor=MagicMock(get_text_channel=AsyncMock(return_value=channel)),
        )
        msg = message()

        await handle(_command(1), msg)

        self.assertEqual(rows.rows[1].status, "pending")
        self.assertEqual(maker.session.add.call_args.args[0].payload_json["attempt"], 2)
        msg.ack.assert_awaited_once()
        msg.reject.assert_not_awaited()
