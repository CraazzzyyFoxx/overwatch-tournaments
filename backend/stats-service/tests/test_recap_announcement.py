"""The recap announcement: what it refuses, and the one row and command it queues. No database, no Discord."""

from __future__ import annotations

import sys
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "stats-service"))

from shared.schemas.events import DiscordCommandEvent  # noqa: E402
from src.services import recap_announcement as ra  # noqa: E402


def _settings(**over):
    values = {
        "recap_announcement_workspace_id": 7,
        "recap_announcement_channel_id": 555,
        "public_site_url": "https://owt.example/",
        "environment": "production",
    }
    values.update(over)
    return SimpleNamespace(**values)


class _Session:
    def __init__(self, guild) -> None:
        self.guild = guild
        self.commit = AsyncMock()

    async def execute(self, _statement):
        return SimpleNamespace(first=lambda: self.guild)


def _factory(session, opened: list):
    @asynccontextmanager
    async def make():
        opened.append(session)
        yield session

    return make


_GUILD = SimpleNamespace(discord_guild_id="99", discord_guild_verified_at=datetime(2026, 1, 1, tzinfo=UTC))


class ConfigurationTests(IsolatedAsyncioTestCase):
    async def test_unconfigured_raises_before_any_session_is_opened(self) -> None:
        cases = {
            "no workspace": {"recap_announcement_workspace_id": None},
            "no channel": {"recap_announcement_channel_id": None},
            "zero channel": {"recap_announcement_channel_id": 0},
            "no site url": {"public_site_url": None},
            "blank site url": {"public_site_url": "  "},
            "relative site url": {"public_site_url": "/recap"},
            "javascript url": {"public_site_url": "javascript:alert(1)"},
            "credentials": {"public_site_url": "https://user:pw@owt.example"},
            "query": {"public_site_url": "https://owt.example/?next=https://evil.example"},
            "fragment": {"public_site_url": "https://owt.example/#x"},
            "plain http in production": {"public_site_url": "http://owt.example"},
        }
        for name, over in cases.items():
            opened: list = []
            with self.subTest(name), patch.object(ra.discord_messages, "send_command", AsyncMock()) as send:
                settings = _settings(**over)
                self.assertFalse(ra.is_configured(settings))
                with self.assertRaises(ra.RecapAnnouncementNotConfigured):
                    await ra.announce(2026, session_factory=_factory(_Session(_GUILD), opened), settings=settings)
                self.assertEqual([], opened)
                send.assert_not_awaited()

    async def test_http_is_fine_outside_production(self) -> None:
        self.assertTrue(ra.is_configured(_settings(environment="development", public_site_url="http://localhost:3000")))

    async def test_implausible_years_are_rejected(self) -> None:
        for year in (True, 0, 1999, 3000, "2026", 2026.0):
            with self.subTest(year=year), self.assertRaises(ValueError):
                await ra.announce(year, settings=_settings())  # type: ignore[arg-type]


class AnnounceTests(IsolatedAsyncioTestCase):
    async def test_a_workspace_without_a_verified_guild_is_refused(self) -> None:
        for guild in (
            None,
            SimpleNamespace(discord_guild_id=None, discord_guild_verified_at=None),
            SimpleNamespace(discord_guild_id="99", discord_guild_verified_at=None),
        ):
            session = _Session(guild)
            with self.subTest(guild=guild), patch.object(ra.discord_messages, "send_command", AsyncMock()) as send:
                with self.assertRaises(ra.RecapAnnouncementError):
                    await ra.announce(2026, session_factory=_factory(session, []), settings=_settings())
                send.assert_not_awaited()
                session.commit.assert_not_awaited()

    async def test_queues_one_russian_message_with_the_deep_link_and_commits_once(self) -> None:
        session = _Session(_GUILD)
        command = DiscordCommandEvent(action="send", message_ref=1)
        with (
            patch.object(ra.discord_messages, "send_command", AsyncMock(return_value=command)) as send,
            patch.object(ra.discord_messages, "enqueue", AsyncMock()) as enqueue,
        ):
            await ra.announce(2026, session_factory=_factory(session, []), settings=_settings())

        kwargs = send.await_args.kwargs
        self.assertEqual(
            ("recap.announcement", 7, 555, "recap:2026"),
            (kwargs["kind"], kwargs["workspace_id"], kwargs["channel_id"], kwargs["dedupe_key"]),
        )
        self.assertNotIn("discord_user_id", kwargs)
        payload = kwargs["payload"]
        self.assertEqual("https://owt.example/recap/2026", payload["url"])
        self.assertIn("2026", payload["title"])
        self.assertRegex(payload["title"] + payload["text"] + payload["label"], "[А-Яа-я]")
        enqueue.assert_awaited_once_with(session, [command])
        session.commit.assert_awaited_once()

    async def test_an_already_announced_year_queues_nothing(self) -> None:
        session = _Session(_GUILD)
        with (
            patch.object(ra.discord_messages, "send_command", AsyncMock(return_value=None)),
            patch.object(ra.discord_messages, "enqueue", AsyncMock()) as enqueue,
        ):
            await ra.announce(2026, session_factory=_factory(session, []), settings=_settings())
        enqueue.assert_not_awaited()
        session.commit.assert_not_awaited()

    async def test_a_failed_enqueue_propagates_and_is_not_committed(self) -> None:
        session = _Session(_GUILD)
        with (
            patch.object(
                ra.discord_messages,
                "send_command",
                AsyncMock(return_value=DiscordCommandEvent(action="send", message_ref=1)),
            ),
            patch.object(ra.discord_messages, "enqueue", AsyncMock(side_effect=RuntimeError("db down"))),
        ):
            with self.assertRaises(RuntimeError):
                await ra.announce(2026, session_factory=_factory(session, []), settings=_settings())
        session.commit.assert_not_awaited()
