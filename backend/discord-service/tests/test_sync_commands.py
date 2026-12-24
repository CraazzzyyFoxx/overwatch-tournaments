"""Both slash commands are published from a login that starts nothing of the running worker."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

# See test_member_roles_rpc.py: importing `src.*` pulls in the service Settings,
# which needs the env block conftest.py installs.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import discord  # noqa: E402
from discord import app_commands  # noqa: E402

from src.rabbit.gateway import DiscordRabbitGateway  # noqa: E402
from src.tools.sync_commands import sync  # noqa: E402

_USER = {"id": "1", "username": "owt", "discriminator": "0", "avatar": None, "bot": True}


class SyncCommandsTests(IsolatedAsyncioTestCase):
    async def test_both_commands_are_published_without_a_second_listener(self) -> None:
        async def published(tree: app_commands.CommandTree, *, guild: discord.Object | None = None) -> list:
            return tree.get_commands(guild=guild)

        application = SimpleNamespace(id=1, flags=discord.ApplicationFlags(), interactions_endpoint_url=None)
        with (
            patch.object(discord.http.HTTPClient, "static_login", AsyncMock(return_value=_USER)),
            patch.object(discord.Client, "application_info", AsyncMock(return_value=application)),
            patch.object(app_commands.CommandTree, "sync", published),
            patch.object(DiscordRabbitGateway, "start", AsyncMock()) as listener,
        ):
            self.assertCountEqual(["mix", "session"], await sync(None))
            self.assertCountEqual(["mix", "session"], await sync(42))
        listener.assert_not_awaited()
