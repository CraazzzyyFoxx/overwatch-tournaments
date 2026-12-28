"""Wires the bot onto RabbitMQ: the platform's ``discord_message`` commands, the
mix projector, match-log verdicts, tournament changes that move the
watched-channel set, the guild/member/voice lookups other services call and
the ``rpc.discord.*`` API (:mod:`src.rpc_api`).

A command is ``send`` or ``delete`` and names a ``discord_message`` row
(``message_ref``) -- nothing else. The row says where the message goes and
what it is about; the bot renders the card from it (:mod:`src.render`), and
being the only process that hears Discord answer, writes back what happened.
The row -- not the command -- is what makes a redelivery harmless and what a
later delete is resolved from.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import discord
import sqlalchemy as sa
from faststream.rabbit import Channel, RabbitBroker, RabbitQueue
from faststream.rabbit.annotations import RabbitMessage
from loguru import logger
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared import models
from shared.messaging.config import (
    CACHE_INVALIDATION_DISCORD_VOICE_DLQ,
    DISCORD_COMMANDS_DLQ,
    DISCORD_COMMANDS_QUEUE,
    DISCORD_GUILD_CHANNELS_DLQ,
    DISCORD_GUILD_CHANNELS_QUEUE,
    DISCORD_GUILD_INFO_DLQ,
    DISCORD_GUILD_INFO_QUEUE,
    DISCORD_GUILD_ROLES_DLQ,
    DISCORD_GUILD_ROLES_QUEUE,
    DISCORD_MEMBER_ROLES_DLQ,
    DISCORD_MEMBER_ROLES_QUEUE,
    DISCORD_VOICE_MOVE_DLQ,
    DISCORD_VOICE_MOVE_QUEUE,
    DISCORD_VOICE_SYNC_DLQ,
    FLOW_NODE_STATE_CHANGED_ROUTING_KEY,
    MATCH_LOG_RESULT_DLQ,
    MATCH_LOG_RESULT_QUEUE,
    PICKUP_MIX_CHANGED_DLQ,
    TOURNAMENT_EVENTS_EXCHANGE,
    TOURNAMENT_STATE_CHANGED_ROUTING_KEY,
)
from shared.messaging.outbox import drain_outbox
from shared.messaging.topology import declare_dead_letter_queue
from shared.observability import make_rabbit_broker, observe_message_processing, observe_scheduled_job
from shared.repository.discord_message import LIVE_STATUSES, DiscordMessageRepository
from shared.schemas.events import DiscordCommandEvent, FlowNodeStateChangedEvent, MatchLogProcessedEvent
from shared.schemas.rpc import rpc_error, rpc_ok
from shared.services import discord_messages
from shared.services.discord_messages import DM_CLOSED_ERROR, emit_changed, is_paced
from shared.services.notification_dms import waited_too_long
from shared.services.scheduler import IntervalScheduler
from src import rpc_api
from src.core.broker import set_worker_broker
from src.core.config import Settings
from src.interactions.cards import card_view
from src.render import Rendered, lineup_key, render
from src.services.attachment_processor import AttachmentProcessor
from src.services.channel_registry import ChannelRegistry
from src.services.directory import DirectoryOutcome, DiscordDirectoryService
from src.services.mix_projector import MixProjector
from src.services.voice import VoiceMover
from src.services.voice_sync import VoiceSync

_DIRECTORY_CODES = {
    "guild_not_found": "not_found",
    "invalid": "bad_request",
    "error": "internal",
}

# Dead-letter queues of every durable queue this bot consumes. Each one dead-letters to
# ``dlx`` under ``<name>.dlq``, and RabbitMQ creates nothing for that key: undeclared, an
# expired or rejected message vanishes instead of landing where an operator can see it.
_OWNED_DLQS = (
    DISCORD_COMMANDS_DLQ,
    DISCORD_MEMBER_ROLES_DLQ,
    DISCORD_GUILD_ROLES_DLQ,
    DISCORD_GUILD_CHANNELS_DLQ,
    DISCORD_GUILD_INFO_DLQ,
    DISCORD_VOICE_MOVE_DLQ,
    DISCORD_VOICE_SYNC_DLQ,
    CACHE_INVALIDATION_DISCORD_VOICE_DLQ,
    MATCH_LOG_RESULT_DLQ,
    PICKUP_MIX_CHANGED_DLQ,
)


#: Invitations leave one per this many seconds, all communities together: a bot that opens many DMs quickly gets
#: blocked from opening any, urgent ones included.
INVITATION_INTERVAL_SECONDS = 3.0

#: How many times a message Discord keeps putting off is tried before it is given up.
MAX_SEND_ATTEMPTS = 5

#: The wait after a first "not now" that names none; it doubles with every further one.
DEFAULT_WAIT_SECONDS = 60.0

#: How long a DM may take to open. discord.py waits out Discord's limit inside the call, for minutes if it has to.
OPEN_DM_TIMEOUT_SECONDS = 10.0

#: "Not now" without HTTP 429: opening direct messages too fast, and the bot flagged by the anti-spam system.
_NOT_NOW_CODES = frozenset({40003, 20026})


class DiscordNotNow(Exception):
    """Discord put this message off; ``retry_after`` is the wait it named, if it named one."""

    def __init__(self, reason: str, retry_after: float | None = None) -> None:
        super().__init__(reason)
        self.retry_after = retry_after


@contextmanager
def _not_now() -> Iterator[None]:
    """Raise :class:`DiscordNotNow` for the refusals that pass with time; every other one goes through as it is."""
    try:
        yield
    except discord.HTTPException as exc:
        if exc.status != 429 and exc.code not in _NOT_NOW_CODES:
            raise
        raise DiscordNotNow(_discord_error(exc), _seconds(exc.response.headers.get("Retry-After"))) from exc


def _seconds(retry_after: str | None) -> float | None:
    """The ``Retry-After`` header in seconds; ``None`` without one, or when it is a date."""
    try:
        return float(retry_after or 0) or None
    except ValueError:
        return None


def _directory_reply(outcome: DirectoryOutcome) -> dict[str, Any]:
    if outcome.status == "success":
        return rpc_ok(outcome.payload)
    code = _DIRECTORY_CODES.get(outcome.status, "internal")
    message = str(outcome.payload.get("error") or outcome.status)
    return rpc_error(code, message)


def _discord_error(exc: discord.HTTPException) -> str:
    return f"HTTP {exc.status} (code {exc.code}): {exc.text}"


class DiscordRabbitGateway:
    """Owns the broker's lifecycle and every RabbitMQ subscriber this service exposes."""

    def __init__(
        self,
        *,
        settings: Settings,
        processor: AttachmentProcessor,
        registry: ChannelRegistry,
        directory: DiscordDirectoryService,
        voice: VoiceMover,
        voice_sync: VoiceSync,
        bot: discord.Client,
        session_maker: async_sessionmaker[AsyncSession],
        projector: MixProjector,
        messages: DiscordMessageRepository = DiscordMessageRepository(),
        renderer: Callable[..., Any] = render,
    ) -> None:
        self._settings = settings
        self._processor = processor
        self._registry = registry
        self._directory = directory
        self._voice = voice
        self._voice_sync = voice_sync
        self._bot = bot
        self._session_maker = session_maker
        self._projector = projector
        self._messages = messages
        self._render = renderer
        self._broker: RabbitBroker | None = None
        self._outbox = IntervalScheduler(job_id="event_outbox_drain", label="Outbox drain", logger=logger)
        self._invitations: asyncio.Task[None] | None = None
        #: The same clock: until when Discord said it opens no more DMs.
        self._dms_limited_until = 0.0
        #: DMs still being opened after their message stopped waiting; held here or they would be garbage-collected.
        self._opening: set[asyncio.Task[discord.User]] = set()
        #: The invitation Discord put off last, and how many times.
        self._refused_invitation = (0, 0)

    async def start(self) -> None:
        if not self._settings.broker_url:
            logger.info("ℹ️ RABBITMQ_URL not set; RabbitMQ listener disabled")
            return

        broker = make_rabbit_broker(self._settings.broker_url, logger=logger)
        # Held before any consumer starts: a send renders through it (the mix view RPC).
        self._broker = broker
        self._register(broker)
        # The DLQs exist before the first consumer can reject into them.
        await broker.connect()
        for dlq in _OWNED_DLQS:
            await declare_dead_letter_queue(broker, dlq)
        await broker.start()
        # Publish to the global only once the broker is actually started: gateway
        # member events fire as soon as discord.py connects and publish through it
        # (MembershipEventsCog). A half-initialised global there means a publish
        # against a broker with no connection.
        set_worker_broker(broker)
        self._outbox.start(drain_outbox, seconds=1, args=(self._session_maker, broker))
        self._invitations = asyncio.create_task(self._send_invitations())
        logger.success(f"✅ RabbitMQ listener started (queue='{DISCORD_COMMANDS_QUEUE}')")

    async def close(self) -> None:
        self._projector.close()
        if self._invitations is not None:
            self._invitations.cancel()
        self._outbox.shutdown()
        if self._broker is None:
            return
        try:
            await self._broker.stop()
        finally:
            self._broker = None
            set_worker_broker(None)

    # --- discord_message state -----------------------------------------------

    async def _settle(self, session: AsyncSession, row: models.DiscordMessage, change: Awaitable[Any]) -> Any:
        """Commit one status change and tell the page that shows this subject.

        A database failure here is logged, never raised: by the time it runs
        Discord has already acted, and nacking the command would send or delete
        the message a second time. The row keeps its old status -- a ``pending``
        that reads ``lost`` once the command's TTL passes, which is visible and
        fixable, unlike a card posted twice.
        """
        row_id = row.id  # a rollback expires the row
        try:
            applied = await change
            await emit_changed(session, row)
            await session.commit()
            return applied
        except Exception as exc:
            await session.rollback()
            logger.error(f"❌ Could not record the new state of discord_message {row_id}: {exc}")
            return None

    async def _fail(
        self, session: AsyncSession, row: models.DiscordMessage, reason: str, *, hold_until: datetime | None = None
    ) -> None:
        """This message will never be sent; whoever asked for it reads why."""
        change = self._messages.mark_failed(session, row.id, error=reason, hold_until=hold_until)
        await self._settle(session, row, change)

    async def _row_to_send(
        self, session: AsyncSession, ref: int, msg: RabbitMessage, observation: Any
    ) -> models.DiscordMessage | None:
        """The row this send still has to produce, or ``None`` when it is settled here.

        The row, not the command, decides whether Discord is touched at all.
        Nothing upstream de-duplicates ``discord_commands``, so a redelivery is
        caught here: a row past ``pending`` has already been sent (or refused)
        and the repeat is acked without a second message. A row a delete got to
        first is closed without ever being sent -- that delete acked on the
        promise that this handler would finish its job.
        """
        row = await self._messages.get(session, ref)
        if row is None:
            observation.set_status("not_found")
            logger.error(f"❌ discord_message {ref} is gone; dropping its send")
            await msg.reject()
            return None

        if row.status == "deleting":
            observation.set_status("deleted")
            logger.info(f"🗑️ discord_message {row.id} was deleted before it was sent; sending nothing")
            await self._settle(session, row, self._messages.mark_deleted(session, row.id))
            await msg.ack()
            return None

        if row.status != "pending":
            observation.set_status("already_sent")
            logger.warning(f"⚠️ discord_message {row.id} is {row.status}; dropping a repeated send")
            await msg.ack()
            return None

        return row

    async def _rendered(self, session: AsyncSession, row: models.DiscordMessage) -> Rendered | None:
        """The card to send, or ``None`` with the row failed: there is nothing left to show."""
        rendered = await self._render(session, row, broker=self._broker)
        if isinstance(rendered, Rendered):
            await session.commit()  # end the read: what follows may wait on Discord's rate limit
            return rendered
        logger.warning(f"⚠️ discord_message {row.id} ({row.kind} {row.subject}) has nothing to show; not sending it")
        await self._fail(session, row, "nothing to render")
        return None

    async def _workspace_guild_id(self, session: AsyncSession, workspace_id: int | None) -> str | None:
        if workspace_id is None:
            return None
        return await session.scalar(
            sa.select(models.Workspace.discord_guild_id).where(models.Workspace.id == workspace_id)
        )

    async def _record_posted(
        self, session: AsyncSession, row: models.DiscordMessage, sent: discord.Message, rendered: Rendered
    ) -> None:
        """The row learns where the message landed and what it shows -- or the message is taken back.

        ``mark_posted`` applies only while the row is still ``pending``, and it
        is not when a delete arrived mid-``send``: that delete found no message
        id, left the row ``deleting`` and removed nothing, trusting this
        handler. The bot is the only process holding the message it has just
        created, so it removes it here rather than leaving a card everyone
        believes is gone. ``None`` back from :meth:`_settle` is a database
        failure, not a refusal -- nothing is undone for it.
        """

        async def posted() -> bool:
            await self._messages.set_card(session, row.id, rendered.card.model_dump(mode="json"))
            return await self._messages.mark_posted(
                session, row.id, discord_channel_id=sent.channel.id, discord_message_id=sent.id
            )

        applied = await self._settle(session, row, posted())
        if applied is None:
            return
        if applied:
            if row.kind == "mix.lineup":
                await self._retire_voice_buttons(session, row)
            return

        logger.info(f"🗑️ discord_message {row.id} was deleted while it was being sent; taking the message back")
        try:
            await sent.delete()
        except discord.NotFound:
            pass
        except discord.HTTPException as exc:
            # Left ``deleting``, like every other delete Discord refuses.
            logger.error(f"❌ Could not take back message {sent.id}: {_discord_error(exc)}")
            return
        await self._settle(session, row, self._messages.mark_deleted(session, row.id))

    async def _retire_voice_buttons(self, session: AsyncSession, row: models.DiscordMessage) -> None:
        """A new lineup took the lobby's voice buttons: its older live cards re-render without them."""
        lobby = lineup_key(row.slot)
        for other in await self._messages.for_subject(session, row.subject, statuses=LIVE_STATUSES):
            other_key = lineup_key(other.slot)
            if other.id != row.id and lobby is not None and other_key is not None and other_key[0] == lobby[0]:
                self._projector.schedule(other.id)

    # --- discord_commands ----------------------------------------------------

    async def _send(self, event: DiscordCommandEvent, msg: RabbitMessage, observation: Any) -> None:
        """Render the row and send it where it says: a guild channel, or a user's DMs."""
        async with self._session_maker() as session:
            row = await self._row_to_send(session, event.message_ref, msg, observation)
            if row is None:
                return
            if is_paced(row):
                # Queued by an app-service one release older; ``_send_invitations`` finds the row itself.
                observation.set_status("paced")
                await msg.ack()
                return
            if event.due != row.updated_at:
                # Discord put the message off after this command was queued (the ack was lost): another one is waiting.
                observation.set_status("stale")
                logger.info(f"⏭️ discord_message {row.id} is due at {row.updated_at}; dropping an earlier command")
                await msg.ack()
                return
            if event.due is not None and row.notification_id is not None:
                skipped = await waited_too_long(session, row)
                if skipped is not None:
                    observation.set_status(skipped)
                    await self._drop(session, row, skipped)
                    await msg.ack()
                    return
            logger.info(f"📩 send discord_message {row.id} ({row.kind}) to {row.channel} {row.target}")
            try:
                if row.channel == "discord_dm":
                    refusal = await self._send_dm(session, row)
                    if refusal is not None:
                        observation.set_status(refusal)
                    await (msg.reject() if refusal == "discord_error" else msg.ack())
                else:
                    await self._post(session, row, msg, observation)
            except DiscordNotNow as refused:
                until = self._put_off(row, refused, event.attempt)
                if event.attempt >= MAX_SEND_ATTEMPTS:
                    observation.set_status("discord_error")
                    reason = f"Discord kept putting the message off: {refused}"
                    await self._fail(session, row, reason, hold_until=until)
                    await msg.reject()
                    return
                observation.set_status("postponed")
                await self._postpone(session, row, event, until, reason=str(refused))
                await msg.ack()

    async def _drop(self, session: AsyncSession, row: models.DiscordMessage, skipped: str) -> None:
        logger.info(f"⏭️ discord_message {row.id} ({row.kind}) is not sent: {skipped}")
        await self._fail(session, row, f"not sent: {skipped}")

    def _put_off(self, row: models.DiscordMessage, refused: DiscordNotNow, attempt: int) -> datetime:
        """When this message may be tried again; written on its row, that holds every invitation too."""
        delay = refused.retry_after or DEFAULT_WAIT_SECONDS * 2 ** (attempt - 1)
        logger.warning(
            f"⏳ Discord put off discord_message {row.id} ({row.kind}) for {delay:.0f}s, "
            f"attempt {attempt} of {MAX_SEND_ATTEMPTS}: {refused}"
        )
        return datetime.now(UTC) + timedelta(seconds=delay)

    async def _postpone(
        self,
        session: AsyncSession,
        row: models.DiscordMessage,
        event: DiscordCommandEvent,
        until: datetime,
        *,
        reason: str,
    ) -> None:
        """The same command again at ``until``, through the outbox: it survives a restart and holds no consumer."""
        if await self._messages.postpone(session, row.id, since=event.due, until=until, reason=reason):
            command = DiscordCommandEvent(action="send", message_ref=row.id, attempt=event.attempt + 1, due=until)
            await discord_messages.enqueue(session, [command], not_before=until)
            await session.commit()
            return
        # Postponed by a second delivery of the same command already, or deleted meanwhile: that delete left the row to us.
        current = await self._messages.get_for_update(session, row.id)
        if current is not None and current.status == "deleting":
            await self._settle(session, current, self._messages.mark_deleted(session, current.id))

    async def _post(
        self, session: AsyncSession, row: models.DiscordMessage, msg: RabbitMessage, observation: Any
    ) -> None:
        with _not_now():
            channel = await self._processor.get_text_channel(int(row.target))
        if channel is None:
            observation.set_status("not_found")
            logger.error(f"❌ Channel {row.target} not found for discord_message {row.id}")
            await self._fail(session, row, "the channel does not exist or the bot cannot see it")
            await msg.reject()
            return

        # A workspace posts into its own guild only: the channel id came from
        # an admin form, and the bot sits in every workspace's guild.
        guild = getattr(channel, "guild", None)
        guild_id = await self._workspace_guild_id(session, row.workspace_id)
        if guild is None or guild_id is None or str(guild.id) != guild_id:
            observation.set_status("wrong_guild")
            logger.error(
                f"❌ Channel {row.target} is not in the Discord guild of workspace {row.workspace_id}; "
                f"refusing discord_message {row.id}"
            )
            await self._fail(session, row, "channel is not in the workspace's Discord guild")
            await msg.reject()
            return

        rendered = await self._rendered(session, row)
        if rendered is None:
            observation.set_status("nothing_to_render")
            await msg.ack()
            return

        try:
            # The row id as nonce: Discord answers a repeat within its window
            # with the message it already created, so a crash between this
            # send and ``mark_posted`` does not post the card twice.
            with _not_now():
                sent = await channel.send(
                    view=card_view(rendered.card),
                    file=rendered.file,
                    allowed_mentions=rendered.allowed_mentions,
                    nonce=row.id,
                )
        except discord.Forbidden:
            observation.set_status("forbidden")
            logger.error(f"❌ No permission to post in channel {row.target}")
            await self._fail(session, row, "no permission to post in the channel")
            await msg.reject()
            return
        except discord.HTTPException as exc:
            # discord.py already retried 5xx; what is left (a 400 on
            # the payload, an outage outlasting its retries) fails the same way
            # on every requeue.
            observation.set_status("discord_error")
            logger.error(f"❌ Discord refused post to channel {row.target}: {_discord_error(exc)}")
            await self._fail(session, row, f"Discord refused the post: {_discord_error(exc)}")
            await msg.reject()
            return

        await self._record_posted(session, row, sent, rendered)
        await msg.ack()

    def dms_limited(self, retry_after: str | None) -> None:
        """Discord refused to open a DM for this long (the ``Retry-After`` header)."""
        self._dms_limited_until = asyncio.get_running_loop().time() + (_seconds(retry_after) or 0)

    async def _open_dm(self, user_id: int) -> discord.User:
        """The user with their DM open, or :class:`DiscordNotNow` when Discord makes the bot wait for it.

        Never cancelled: discord.py may be sleeping out a limit that is the whole bot's. Left to finish, it opens the DM
        and the next attempt finds it open.
        """

        async def open_dm() -> discord.User:
            user = self._bot.get_user(user_id) or await self._bot.fetch_user(user_id)
            await user.create_dm()
            return user

        def finished(task: asyncio.Task[discord.User]) -> None:
            self._opening.discard(task)
            if not task.cancelled():
                task.exception()  # read, or asyncio logs it as never retrieved

        opening = asyncio.create_task(open_dm())
        self._opening.add(opening)
        opening.add_done_callback(finished)
        done, _ = await asyncio.wait({opening}, timeout=OPEN_DM_TIMEOUT_SECONDS)
        if not done:
            left = self._dms_limited_until - asyncio.get_running_loop().time()
            raise DiscordNotNow("Discord does not open the DM yet", left if left > 0 else None)
        return opening.result()

    async def _send_dm(self, session: AsyncSession, row: models.DiscordMessage) -> str | None:
        """``None`` once delivered, else why it never will be; the row says the same."""
        rendered = await self._rendered(session, row)
        if rendered is None:
            return "nothing_to_render"

        user_id = int(row.target)
        try:
            with _not_now():
                user = await self._open_dm(user_id)
                sent = await user.send(
                    view=card_view(rendered.card),
                    file=rendered.file,
                    allowed_mentions=rendered.allowed_mentions,
                    nonce=row.id,
                )
        except discord.Forbidden:
            # DMs closed or no mutual guild: a retry cannot fix either, and the
            # notification is already in the in-app inbox.
            logger.warning(f"⚠️ Cannot DM user {user_id}: DMs closed")
            await self._fail(session, row, DM_CLOSED_ERROR)
            return "dm_closed"
        except discord.NotFound:
            logger.warning(f"⚠️ Discord user {user_id} not found for discord_message {row.id}")
            await self._fail(session, row, "the Discord user no longer exists")
            return "not_found"
        except discord.HTTPException as exc:
            logger.error(f"❌ Discord refused DM to user {user_id}: {_discord_error(exc)}")
            await self._fail(session, row, f"Discord refused the DM: {_discord_error(exc)}")
            return "discord_error"

        await self._record_posted(session, row, sent, rendered)
        return None

    async def _delete(self, ref: int, msg: RabbitMessage, observation: Any) -> None:
        async with self._session_maker() as session:
            row = await self._messages.get(session, ref)
            if row is None:
                observation.set_status("not_found")
                logger.error(f"❌ discord_message {ref} is gone; cannot delete it")
                await msg.reject()
                return

            if row.message_id is None:
                # Its own send is still queued (``delete_commands`` already set
                # the row to ``deleting``). Left alone: that status is exactly
                # what the send handler reads before it sends anything, so the
                # message is deleted by never being sent.
                observation.set_status("not_posted")
                logger.info(f"⏳ discord_message {row.id} is not posted yet; its send will close it")
                await msg.ack()
                return

            if row.status not in ("deleting", "posted"):
                observation.set_status("already_settled")
                logger.info(f"ℹ️ discord_message {row.id} is {row.status}; nothing to delete")
                await msg.ack()
                return

            try:
                # No fetch: the ids are enough, and a DM channel answers a
                # delete exactly like a guild one.
                await (
                    self._bot.get_partial_messageable(row.discord_channel_id)
                    .get_partial_message(row.message_id)
                    .delete()
                )
            except discord.NotFound:
                logger.info(f"ℹ️ Message {row.message_id} was already gone; closing its row")
            except discord.HTTPException as exc:
                # Left ``deleting`` on purpose: a requeue would hammer the same
                # refusal, and the page shows the message as still on its way
                # out, which is the truth until someone fixes the permission.
                observation.set_status("discord_error")
                logger.error(f"❌ Could not delete message {row.message_id}: {_discord_error(exc)}")
                await msg.ack()
                return

            await self._settle(session, row, self._messages.mark_deleted(session, row.id))
        await msg.ack()

    # --- invitations ---------------------------------------------------------

    async def _send_invitations(self) -> None:
        """Send what :func:`is_paced` leaves in the table, one per :data:`INVITATION_INTERVAL_SECONDS`.

        The table is the queue: a restart goes on where it stopped. The interval comes first, so restarting in a loop
        does not send faster either.
        """
        await self._bot.wait_until_ready()
        while True:
            await asyncio.sleep(INVITATION_INTERVAL_SECONDS)
            try:
                async with observe_scheduled_job("discord_invitations", traced=False), self._session_maker() as session:
                    await self._send_invitation(session)
            except Exception:
                continue  # logged by ``observe_scheduled_job``; the table still holds what is unsent

    async def _send_invitation(self, session: AsyncSession) -> None:
        """The oldest unsent invitation, unless another DM is waiting (that one goes first) or Discord has us wait."""
        now = datetime.now(UTC)
        row = await self._messages.next_invitation(
            session,
            kind=discord_messages.INVITATION_KIND,
            now=now,
            waiting_since=now - discord_messages.PENDING_TTL,
        )
        if row is None:
            return
        try:
            skipped = await waited_too_long(session, row)
            if skipped is not None:
                await self._drop(session, row, skipped)
                return
            logger.info(f"📩 send discord_message {row.id} ({row.kind}) to {row.channel} {row.target}")
            await self._send_dm(session, row)
        except Exception as exc:
            # An outage or a card that cannot be drawn holds the run like a refusal, but not forever: every other
            # invitation is behind this one.
            refused = exc if isinstance(exc, DiscordNotNow) else DiscordNotNow(repr(exc))
            last_id, times = self._refused_invitation
            attempt = times + 1 if last_id == row.id else 1
            self._refused_invitation = (row.id, attempt)
            until, reason = self._put_off(row, refused, attempt), str(refused)
            async with self._session_maker() as fresh:  # the failure may have broken this session's transaction
                if attempt < MAX_SEND_ATTEMPTS:
                    await self._messages.postpone(fresh, row.id, since=row.updated_at, until=until, reason=reason)
                    await fresh.commit()
                else:
                    await self._fail(fresh, row, f"Discord kept putting the message off: {reason}", hold_until=until)

    async def _on_flow_node_state_changed(self, body: dict[str, Any]) -> None:
        """A node moved: reload the channel map; a stage going live or completing re-plans that tournament's voice."""
        event = FlowNodeStateChangedEvent.model_validate(body)
        await self._registry.reload()
        if event.kind == "stage" and event.new_status in {"live", "completed"}:
            self._voice_sync.request(event.tournament_id)

    # --- subscribers -----------------------------------------------------------

    def _register(self, broker: RabbitBroker) -> None:
        # Its own channel and QoS window: each send renders a card (an RPC, a
        # picture drawn) before Discord answers, and a burst must queue at the
        # broker rather than start one task per delivery.
        @broker.subscriber(DISCORD_COMMANDS_QUEUE, channel=Channel(prefetch_count=4))
        async def handle_discord_command(body: dict[str, Any], msg: RabbitMessage) -> None:
            await self._bot.wait_until_ready()
            async with observe_message_processing(
                queue=DISCORD_COMMANDS_QUEUE,
                handler="handle_discord_command",
                message=msg,
                logger=logger,
            ) as observation:
                try:
                    event = DiscordCommandEvent.model_validate(body)
                except ValidationError as e:
                    observation.set_status("invalid")
                    logger.error(f"❌ Invalid discord command payload: {e}")
                    await msg.reject()  # Send to DLQ
                    return

                try:
                    if event.action == "send":
                        await self._send(event, msg, observation)
                    else:
                        await self._delete(event.message_ref, msg, observation)
                except Exception as e:
                    logger.error(f"❌ Error handling discord command: {e}")
                    await msg.nack()  # Requeue for retry
                    raise

        self._projector.register(broker)
        self._voice_sync.register(broker)

        @broker.subscriber(DISCORD_MEMBER_ROLES_QUEUE)
        async def handle_get_member_roles(body: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
            await self._bot.wait_until_ready()
            async with observe_message_processing(
                queue=DISCORD_MEMBER_ROLES_QUEUE,
                handler="handle_get_member_roles",
                message=msg,
                logger=logger,
            ) as observation:
                guild_id = str(body.get("guild_id") or "").strip()
                user_ids = [str(u) for u in (body.get("user_ids") or []) if u]
                outcome = await self._directory.get_member_roles(guild_id, user_ids)
                observation.set_status(outcome.status)
                return _directory_reply(outcome)

        @broker.subscriber(DISCORD_GUILD_ROLES_QUEUE)
        async def handle_get_guild_roles(body: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
            await self._bot.wait_until_ready()
            async with observe_message_processing(
                queue=DISCORD_GUILD_ROLES_QUEUE,
                handler="handle_get_guild_roles",
                message=msg,
                logger=logger,
            ) as observation:
                guild_id = str(body.get("guild_id") or "").strip()
                outcome = await self._directory.get_guild_roles(guild_id)
                observation.set_status(outcome.status)
                return _directory_reply(outcome)

        @broker.subscriber(DISCORD_GUILD_CHANNELS_QUEUE)
        async def handle_get_guild_channels(body: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
            await self._bot.wait_until_ready()
            async with observe_message_processing(
                queue=DISCORD_GUILD_CHANNELS_QUEUE,
                handler="handle_get_guild_channels",
                message=msg,
                logger=logger,
            ) as observation:
                guild_id = str(body.get("guild_id") or "").strip()
                outcome = await self._directory.get_guild_channels(guild_id)
                observation.set_status(outcome.status)
                return _directory_reply(outcome)

        @broker.subscriber(DISCORD_GUILD_INFO_QUEUE)
        async def handle_get_guild_info(body: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
            await self._bot.wait_until_ready()
            async with observe_message_processing(
                queue=DISCORD_GUILD_INFO_QUEUE,
                handler="handle_get_guild_info",
                message=msg,
                logger=logger,
            ) as observation:
                guild_id = str(body.get("guild_id") or "").strip()
                outcome = await self._directory.get_guild_info(guild_id)
                observation.set_status(outcome.status)
                return _directory_reply(outcome)

        @broker.subscriber(DISCORD_VOICE_MOVE_QUEUE)
        async def handle_voice_move(body: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
            await self._bot.wait_until_ready()
            async with observe_message_processing(
                queue=DISCORD_VOICE_MOVE_QUEUE,
                handler="handle_voice_move",
                message=msg,
                logger=logger,
            ) as observation:
                outcome = await self._voice.move(
                    str(body.get("guild_id") or "").strip(),
                    category_id=str(body.get("category_id") or "").strip(),
                    moves=list(body.get("moves") or []),
                    drain=body.get("drain") or None,
                )
                observation.set_status(outcome.status)
                return _directory_reply(outcome)

        @broker.subscriber(MATCH_LOG_RESULT_QUEUE)
        async def handle_match_log_result(body: dict[str, Any], msg: RabbitMessage) -> None:
            """Stats's verdict for one uploaded file, put on the message it came from.

            One durable work queue: the event names its message, so any replica can
            answer it. A message that is gone from Discord is not worth a retry.
            """
            await self._bot.wait_until_ready()
            async with observe_message_processing(
                queue=MATCH_LOG_RESULT_QUEUE,
                handler="handle_match_log_result",
                message=msg,
                logger=logger,
            ) as observation:
                try:
                    event = MatchLogProcessedEvent.model_validate(body)
                except ValidationError as e:
                    observation.set_status("invalid")
                    logger.error(f"❌ Invalid match_log_processed payload: {e}")
                    await msg.reject()  # Send to DLQ
                    return

                if event.channel_id is None or event.message_id is None:
                    observation.set_status("no_message")
                    logger.info(f"ℹ️ Verdict for {event.filename} names no Discord message; nothing to react on")
                    return

                channel = await self._processor.get_text_channel(event.channel_id)
                try:
                    message = await channel.fetch_message(event.message_id) if channel is not None else None
                except discord.NotFound, discord.Forbidden:
                    message = None
                if message is None:
                    observation.set_status("not_found")
                    logger.warning(
                        f"⚠️ Message {event.message_id} in channel {event.channel_id} is gone or hidden; "
                        f"dropping the verdict for {event.filename}"
                    )
                    return

                await self._processor.apply_result(message, event)

        # Each replica keeps its own watched-channel set, so each one needs every
        # change: a server-named, exclusive, auto-deleted queue per replica. A
        # binding changed through ``rpc.discord.channel.*`` reloads in-process.
        @broker.subscriber(
            RabbitQueue("", exclusive=True, auto_delete=True, routing_key=TOURNAMENT_STATE_CHANGED_ROUTING_KEY),
            TOURNAMENT_EVENTS_EXCHANGE,
        )
        async def handle_channel_registry_change(body: dict[str, Any], msg: RabbitMessage) -> None:
            async with observe_message_processing(
                queue="channel_registry",
                handler="handle_channel_registry_change",
                message=msg,
                logger=logger,
            ):
                await self._registry.reload()
                # A finished tournament loses its channels; a started one gets its team voices.
                if isinstance(tournament_id := body.get("tournament_id"), int):
                    self._voice_sync.request(tournament_id)

        @broker.subscriber(
            RabbitQueue("", exclusive=True, auto_delete=True, routing_key=FLOW_NODE_STATE_CHANGED_ROUTING_KEY),
            TOURNAMENT_EVENTS_EXCHANGE,
        )
        async def handle_flow_node_state_changed(body: dict[str, Any], msg: RabbitMessage) -> None:
            async with observe_message_processing(
                queue="flow_node_state",
                handler="handle_flow_node_state_changed",
                message=msg,
                logger=logger,
            ):
                await self._on_flow_node_state_changed(body)

        rpc_api.register(
            broker,
            bot=self._bot,
            registry=self._registry,
            directory=self._directory,
            session_maker=self._session_maker,
            logger=logger,
        )
