"""The one general Discord post that tells a community its yearly recap is open.

``announce(year)`` is the whole dispatch: it checks its configuration, builds the Russian text and the deep link, and
files ONE ``discord_message`` row plus its command through the outbox, in one transaction. discord-service renders and
posts it (``recap.announcement`` in ``discord-service/src/render/recap.py``). Nothing here talks to Discord.

When to call it, and calling it once, belong to the caller (the worker's schedule and its once-only claim). Two things
still hold if the caller slips: the row is claimed under ``recap:<year>`` (``discord_message``'s unique
``(channel, target, dedupe_key)``), so a second call for the same year and channel posts nothing, and the bot only
posts into the Discord guild verified for the workspace named in the row.

Failure semantics: every failure raises and nothing is queued -- the caller decides whether to retry. A deployment that
has not opted in raises :class:`RecapAnnouncementNotConfigured` before it touches the database; check
:func:`is_configured` first to treat "not opted in" as "nothing to do".
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any
from urllib.parse import urlsplit

import sqlalchemy as sa
from loguru import logger

from shared import models
from shared.services import discord_messages
from src.core import config, db

__all__ = ("KIND", "RecapAnnouncementError", "RecapAnnouncementNotConfigured", "announce", "is_configured")

#: The ``discord_message.kind`` discord-service renders as the recap card.
KIND = "recap.announcement"
_SLOT = "announcement"

_FIRST_YEAR, _LAST_YEAR = 2000, 2999


class RecapAnnouncementError(RuntimeError):
    """The announcement was refused; nothing was queued."""


class RecapAnnouncementNotConfigured(RecapAnnouncementError):
    """This deployment has not opted in (workspace, channel or site URL missing or unusable)."""


def _site_base(settings: Any) -> str:
    """The configured public origin without a trailing slash; raises when it is not a safe absolute http(s) URL."""
    raw = (settings.public_site_url or "").strip()
    if not raw:
        raise RecapAnnouncementNotConfigured("PUBLIC_SITE_URL is not set")
    parts = urlsplit(raw)
    # A link inside a platform post must be a plain origin: no credentials, query or fragment to smuggle a redirect.
    plain = not (parts.username or parts.password or parts.query or parts.fragment)
    if parts.scheme not in ("http", "https") or not parts.hostname or not plain:
        raise RecapAnnouncementNotConfigured(
            "PUBLIC_SITE_URL must be an absolute http(s) URL without credentials, query or fragment"
        )
    if settings.environment == "production" and parts.scheme != "https":
        raise RecapAnnouncementNotConfigured("PUBLIC_SITE_URL must be https in production")
    return raw.rstrip("/")


def _target(settings: Any) -> tuple[int, int, str]:
    """``(workspace_id, channel_id, site_base)``; raises unless every one is configured."""
    workspace_id = settings.recap_announcement_workspace_id
    channel_id = settings.recap_announcement_channel_id
    if workspace_id is None or channel_id is None or workspace_id <= 0 or channel_id <= 0:
        raise RecapAnnouncementNotConfigured(
            "RECAP_ANNOUNCEMENT_WORKSPACE_ID and RECAP_ANNOUNCEMENT_CHANNEL_ID must both be set"
        )
    return workspace_id, channel_id, _site_base(settings)


def is_configured(settings: Any = None) -> bool:
    """Whether :func:`announce` would get past its configuration check (it still reads the database)."""
    try:
        _target(settings or config.settings)
    except RecapAnnouncementNotConfigured:
        return False
    return True


def _payload(year: int, base: str) -> dict[str, Any]:
    return {
        "year": year,
        "title": f"Итоги {year} года уже на сайте",
        "text": (
            "Мы собрали год сообщества в турнирах и миксах: личные карточки, награды и главные моменты. "
            "Откройте свои итоги и поделитесь ими."
        ),
        "url": f"{base}/recap/{year}",
        "label": "Открыть итоги года",
    }


async def announce(
    year: int,
    *,
    session_factory: Callable[[], Any] | None = None,
    settings: Any = None,
) -> None:
    """Queue the general announcement for ``year``; returns once it is committed to the outbox.

    Raises :class:`RecapAnnouncementNotConfigured` when not opted in, :class:`RecapAnnouncementError` when the
    workspace is gone or has no verified Discord guild, ``ValueError`` for an implausible year, and whatever the
    database raises. A year already announced to this channel returns without queuing anything.
    """
    if isinstance(year, bool) or not isinstance(year, int) or not _FIRST_YEAR <= year <= _LAST_YEAR:
        raise ValueError(f"recap year out of range: {year!r}")
    workspace_id, channel_id, base = _target(settings or config.settings)

    async with (session_factory or db.async_session_maker)() as session:
        guild = (
            await session.execute(
                sa.select(models.Workspace.discord_guild_id, models.Workspace.discord_guild_verified_at).where(
                    models.Workspace.id == workspace_id
                )
            )
        ).first()
        if guild is None or not guild.discord_guild_id or guild.discord_guild_verified_at is None:
            raise RecapAnnouncementError(
                f"workspace {workspace_id} does not exist or has no verified Discord guild; recap {year} not announced"
            )

        command = await discord_messages.send_command(
            session,
            subject=f"recap:{year}",
            slot=_SLOT,
            kind=KIND,
            workspace_id=workspace_id,
            channel_id=channel_id,
            dedupe_key=f"recap:{year}",
            payload=_payload(year, base),
        )
        if command is None:
            logger.info("Recap {} was already announced to channel {}; nothing queued", year, channel_id)
            return
        await discord_messages.enqueue(session, [command])
        await session.commit()
    logger.info("Recap {} announcement queued for channel {}", year, channel_id)
