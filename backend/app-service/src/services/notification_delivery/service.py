"""Turn a delivery event into one Discord message -- or into a recorded skip.

Two flows, one shape: decide whether this event still deserves a message, claim
a ``discord_message`` row for it, then enqueue the bot command naming that row
in the *same* transaction as the claim. That order is the whole design: the row
and the outbox command commit together, so there is no state where the platform
believes it sent something it did not, and a redelivered event (the outbox is
at-least-once) finds the ``dedupe_key`` taken and sends nothing.

Nothing here renders: the row carries the notification payload, and
discord-service draws the card from ``(kind, payload_json)`` when it sends.

Both methods answer with a status string rather than a bool or an exception.
Skips are normal -- no Discord linked, the group switched off, no channel
configured -- and the consumer turns the answer into the metric label that
tells "nothing to do" apart from "something broke". Only a genuine fault
raises, and the existing consumer semantics send that to the DLQ.
"""

from __future__ import annotations

from typing import Any

from shared import models
from shared.repository import TournamentRepository
from shared.repository.notification import NotificationRepository, NotificationWorkspaceConfigRepository
from shared.schemas.events import NotificationBroadcastEvent, NotificationCreatedEvent
from shared.services import discord_messages
from shared.services.notification_dms import dm_skips, dm_target

__all__ = ("NotificationDeliveryService", "notification_delivery_service")


class NotificationDeliveryService:
    def __init__(self) -> None:
        self._notifications = NotificationRepository()
        self._configs = NotificationWorkspaceConfigRepository()
        self._tournaments = TournamentRepository()

    async def deliver_personal(self, session: Any, event: NotificationCreatedEvent) -> str:
        """DM the recipient of one personal notification row.

        The row is re-read rather than carried in the event on purpose: an
        operator can retire a notification between the write and the drain, and
        ``expires_at`` is the only thing that says so.
        """
        row = await self._notifications.get(session, event.notification_id)
        if row is None or row.recipient_auth_user_id is None:
            return "skipped_missing"
        skipped = await dm_skips(session, row.recipient_auth_user_id, [row])
        if row.id in skipped:
            return skipped[row.id]
        payload = row.payload_json or {}

        target = await dm_target(session, row.recipient_auth_user_id)
        if target is None:
            return "skipped_no_discord"

        command = await discord_messages.send_command(
            session,
            subject=discord_messages.notification_subject(row.id),
            slot="dm",
            kind=row.kind,
            workspace_id=row.source_workspace_id,
            discord_user_id=int(target),
            # Keep this key format: stored rows already claimed under it guard
            # their notification against a redelivery.
            dedupe_key=f"notification:{row.id}",
            notification_id=row.id,
            payload=payload,
        )
        if command is None:
            return "duplicate"

        # The bot takes invitations from the table itself, one at a time (``DiscordMessageRepository.next_invitation``).
        if row.kind != discord_messages.INVITATION_KIND:
            await discord_messages.enqueue(session, [command])
        await session.commit()
        return "sent"

    async def deliver_broadcast(self, session: Any, event: NotificationBroadcastEvent) -> str:
        """Post one event to the workspace's notification channel: its game's own, else the common one.

        A workspace that never opened the settings screen has no row and
        therefore no channel: broadcasts for it are dropped, not queued. The
        producer does not know (and must not have to know) whether anybody is
        listening.
        """
        stored = await self._configs.for_workspace(session, event.workspace_id)
        if stored is None or event.kind not in (stored.broadcast_kinds or []):
            return "skipped_no_config"
        channel_id = await self._game_channel(session, stored, event.payload) or stored.discord_channel_id
        if channel_id is None:
            return "skipped_no_config"

        # Keep this key format: a broadcast already claimed under it is not
        # posted a second time.
        dedupe_key = f"{event.kind}:{event.dedupe_key}"
        subject = f"broadcast:{dedupe_key}"
        # The claim is unique per channel; the event is posted once even when the workspace has changed its channel.
        if await discord_messages.repository.for_subject(session, subject, slot="channel"):
            return "duplicate"

        command = await discord_messages.send_command(
            session,
            subject=subject,
            slot="channel",
            kind=event.kind,
            workspace_id=event.workspace_id,
            channel_id=channel_id,
            dedupe_key=dedupe_key,
            payload=event.payload,
        )
        if command is None:
            return "duplicate"

        await discord_messages.enqueue(session, [command])
        await session.commit()
        return "sent"

    async def _game_channel(
        self, session: Any, stored: models.NotificationWorkspaceConfig, payload: dict[str, Any]
    ) -> int | None:
        """The channel the event's game has of its own; ``None`` when it has none, or the event is of no game."""
        tournament_id = payload.get("tournament_id")
        if not stored.discord_channels or not isinstance(tournament_id, int):
            return None
        owner = await self._tournaments.get_owner(session, tournament_id)
        channel = stored.discord_channels.get(owner[1]) if owner is not None else None
        return int(channel) if channel else None


notification_delivery_service = NotificationDeliveryService()
