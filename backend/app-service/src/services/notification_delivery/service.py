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

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa

from shared import models
from shared.repository import TournamentRepository
from shared.repository.notification import (
    NotificationPreferenceRepository,
    NotificationRepository,
    NotificationWorkspaceConfigRepository,
)
from shared.schemas.events import NotificationBroadcastEvent, NotificationCreatedEvent
from shared.services import discord_messages
from shared.services.notifications import NOTIFICATION_KIND_GROUPS, wants_discord_dm
from shared.services.subscriptions.strategies import load_provider_user_ids

__all__ = ("NotificationDeliveryService", "notification_delivery_service")


class NotificationDeliveryService:
    def __init__(self) -> None:
        self._notifications = NotificationRepository()
        self._preferences = NotificationPreferenceRepository()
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
        skipped = await self.skips(session, row.recipient_auth_user_id, [row])
        if row.id in skipped:
            return skipped[row.id]
        payload = row.payload_json or {}

        linked = await load_provider_user_ids(
            session,
            auth_user_ids=[row.recipient_auth_user_id],
            oauth_provider="discord",
        )
        # Earliest-linked account wins when somebody connected several.
        targets = linked.get(row.recipient_auth_user_id) or []
        if not targets:
            return "skipped_no_discord"
        target = targets[0]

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

        await discord_messages.enqueue(session, [command])
        await session.commit()
        return "sent"

    async def skips(self, session: Any, auth_user_id: int, rows: Sequence[models.Notification]) -> dict[int, str]:
        """Which of one account's notifications may not be DMed (any more), by id, and why."""
        stored = await self._preferences.stored_discord_dm(session, auth_user_id)
        skipped: dict[int, str] = {}
        tournaments: dict[int, int] = {}
        for row in rows:
            tournament_id = (row.payload_json or {}).get("tournament_id")
            if _expired(row.expires_at):
                skipped[row.id] = "skipped_missing"
            elif not wants_discord_dm(stored, row.kind, workspace_id=row.source_workspace_id):
                skipped[row.id] = "skipped_pref_off"
            # The organizer's mute silences what the tournament tells its players,
            # not the organizers' own pager about it.
            elif isinstance(tournament_id, int) and NOTIFICATION_KIND_GROUPS.get(row.kind) != "staff":
                tournaments[row.id] = tournament_id
        if tournaments:
            # Read now, not at write time: the organizer's switch also stops a
            # DM still waiting in the outbox. A deleted tournament mutes nothing.
            result = await session.execute(
                sa.select(models.Tournament.id).where(
                    models.Tournament.id.in_(set(tournaments.values())),
                    models.Tournament.discord_dms_enabled.is_(False),
                )
            )
            muted = set(result.scalars().all())
            skipped.update(
                (row_id, "skipped_tournament_muted")
                for row_id, tournament_id in tournaments.items()
                if tournament_id in muted
            )
        return skipped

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


def _expired(expires_at: datetime | None) -> bool:
    """Retired before the DM went out. Naive values are read as UTC."""
    if expires_at is None:
        return False
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    return expires_at <= datetime.now(UTC)


notification_delivery_service = NotificationDeliveryService()
