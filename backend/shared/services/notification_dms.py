"""Whether a personal notification may still go out as a Discord DM.

Asked twice: by app-service when it claims the message, and by the bot again before one that waited (an invitation, or
a DM Discord put off) leaves, which may be long after the claim.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa

from shared import models
from shared.repository.notification import NotificationPreferenceRepository, NotificationRepository
from shared.repository.notification_recipients import NotificationRecipientRepository
from shared.services.discord_messages import INVITATION_KIND
from shared.services.notifications import NOTIFICATION_KIND_GROUPS, wants_discord_dm
from shared.services.subscriptions.strategies import load_provider_user_ids

__all__ = ("dm_skips", "dm_target", "waited_too_long")

_notifications = NotificationRepository()
_preferences = NotificationPreferenceRepository()
_recipients = NotificationRecipientRepository()


async def dm_target(session: Any, auth_user_id: int) -> str | None:
    """The Discord account this user's DMs go to: the earliest-linked one when somebody connected several."""
    linked = await load_provider_user_ids(session, auth_user_ids=[auth_user_id], oauth_provider="discord")
    return next(iter(linked.get(auth_user_id) or ()), None)


async def waited_too_long(session: Any, message: models.DiscordMessage) -> str | None:
    """Why this claimed DM may not be sent any more; ``None`` when it still may."""
    notification = await _notifications.get(session, message.notification_id)
    if notification is None or notification.recipient_auth_user_id is None:
        return "skipped_missing"
    account = notification.recipient_auth_user_id
    skipped = (await dm_skips(session, account, [notification])).get(notification.id)
    if skipped is None and await dm_target(session, account) != message.target:
        return "skipped_account_changed"
    return skipped


async def dm_skips(session: Any, auth_user_id: int, rows: Sequence[models.Notification]) -> dict[int, str]:
    """Which of one account's notifications may not be DMed (any more), by id, and why."""
    stored = await _preferences.stored_discord_dm(session, auth_user_id)
    skipped: dict[int, str] = {}
    tournaments: dict[int, int] = {}
    for row in rows:
        payload = row.payload_json or {}
        tournament_id = payload.get("tournament_id")
        if _expired(row.expires_at):
            skipped[row.id] = "skipped_missing"
        elif not wants_discord_dm(stored, row.kind, workspace_id=row.source_workspace_id):
            skipped[row.id] = "skipped_pref_off"
        elif payload.get("asked") and not await _preferences.tournament_news(session, auth_user_id):
            # They asked for it, and took that back while it waited its turn.
            skipped[row.id] = "skipped_pref_off"
        elif row.kind == INVITATION_KIND and not await _recipients.can_still_sign_up(
            session, auth_user_id, registration_node_id=payload["registration_node_id"]
        ):
            skipped[row.id] = "skipped_invitation_over"
        elif row.kind == "mix.soon" and not await _recipients.mix_still_starts(
            session,
            auth_user_id,
            custom_game_id=payload["custom_game_id"],
            starts_at=datetime.fromisoformat(payload["scheduled_at"]),
        ):
            skipped[row.id] = "skipped_mix_changed"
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


def _expired(expires_at: datetime | None) -> bool:
    """Retired before the DM went out. Naive values are read as UTC."""
    if expires_at is None:
        return False
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    return expires_at <= datetime.now(UTC)
