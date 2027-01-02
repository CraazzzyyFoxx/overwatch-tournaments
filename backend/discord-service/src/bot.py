"""The platform's Discord bot.

Subclasses ``commands.Bot`` (rather than a bare ``discord.Client``) for its
Cog/extension machinery. It reacts to gateway events (via Cogs), RabbitMQ
commands, RPC and mix changes (via ``DiscordRabbitGateway`` and the
``MixProjector`` it registers), and the action buttons on the cards it sends
(``InteractionsCog``, which also carries the ``/mix`` command group). The
command tree is never synced from here: a sync is a deploy step, run by hand
through ``python -m src.tools.sync_commands``.
"""

from __future__ import annotations

from typing import Any

import aiohttp
import discord
from discord.ext import commands, tasks

from shared.observability import start_worker_metrics_server
from src.cogs.interactions import InteractionsCog
from src.cogs.log_ingestion import LogIngestionCog
from src.cogs.membership import MembershipEventsCog
from src.cogs.voice import VoiceChannelsCog
from src.core.config import Settings
from src.core.db import async_engine, async_session_maker
from src.interactions.dispatcher import ActionDispatcher
from src.interactions.emoji import registry as emoji_registry
from src.rabbit.gateway import DiscordRabbitGateway
from src.services.attachment_client import AttachmentClientFactory
from src.services.attachment_processor import AttachmentProcessor
from src.services.channel_registry import ChannelRegistry
from src.services.directory import DiscordDirectoryService
from src.services.guild_queue import GuildQueues
from src.services.mix_projector import MixProjector
from src.services.voice import VoiceMover
from src.services.voice_sync import VoiceSync
from src.watchdog import GatewayWatchdog


def _build_intents() -> discord.Intents:
    intents = discord.Intents.default()
    intents.messages = True
    intents.message_content = True
    intents.reactions = True
    intents.guilds = True
    intents.members = True
    intents.voice_states = True  # who sits in which voice: the mix mover reads it
    return intents


class LogCollectorBot(commands.Bot):
    def __init__(self, settings: Settings) -> None:
        super().__init__(
            # No prefix commands are registered -- kept only so the Cog
            # machinery (unavailable on a bare discord.Client) works.
            command_prefix=commands.when_mentioned,
            intents=_build_intents(),
            proxy=settings.proxy_url,
            http_trace=self._rate_limit_trace(),
        )
        self.settings = settings
        self.session_maker = async_session_maker

        self.channel_registry = ChannelRegistry(session_maker=self.session_maker)
        self.attachment_processor = AttachmentProcessor(
            client=self,
            attachment_clients=AttachmentClientFactory(settings),
            registry=self.channel_registry,
        )
        self.directory = DiscordDirectoryService(self)
        self.guild_queues = GuildQueues()
        self.voice = VoiceMover(self, self.guild_queues)
        self.voice_sync = VoiceSync(bot=self, session_maker=self.session_maker, queues=self.guild_queues)
        self.action_dispatcher = ActionDispatcher(site_url=settings.public_site_url, session_maker=self.session_maker)
        self.rabbit_gateway = DiscordRabbitGateway(
            settings=settings,
            processor=self.attachment_processor,
            registry=self.channel_registry,
            directory=self.directory,
            voice=self.voice,
            voice_sync=self.voice_sync,
            bot=self,
            session_maker=self.session_maker,
            projector=MixProjector(bot=self, session_maker=self.session_maker),
        )
        self.watchdog = GatewayWatchdog(
            self,
            heartbeat_path=settings.gateway_heartbeat_path,
            unready_timeout=settings.gateway_unready_timeout_seconds,
        )

    def _rate_limit_trace(self) -> aiohttp.TraceConfig:
        """Tell the gateway how long Discord stopped it from opening DMs: discord.py waits that out and says nothing."""

        async def on_request_end(_session: Any, _context: Any, params: aiohttp.TraceRequestEndParams) -> None:
            if params.response.status == 429 and params.url.path.endswith("/users/@me/channels"):
                self.rabbit_gateway.dms_limited(params.response.headers.get("Retry-After"))

        trace = aiohttp.TraceConfig()
        trace.on_request_end.append(on_request_end)
        return trace

    async def setup_hook(self) -> None:
        # Here rather than in main.py: the event-loop lag monitor needs the running loop.
        start_worker_metrics_server(
            self.settings.worker_metrics_port, service="discord-worker", engines={"main": async_engine}
        )
        # Before anything can send a card: the first post must already wear the emoji.
        await emoji_registry.load(self)
        self._reload_emoji.start()
        await self.add_cog(LogIngestionCog(self))
        await self.add_cog(MembershipEventsCog(self))
        await self.add_cog(VoiceChannelsCog(self))
        await self.add_cog(InteractionsCog(self))
        await self.rabbit_gateway.start()
        self.watchdog.start()

    @tasks.loop(minutes=10)
    async def _reload_emoji(self) -> None:
        """Pick up emoji uploaded while the bot runs (``discord-emoji`` job, ``--grids``).

        The registry is a name -> emoji map read from Discord; re-reading it is
        one REST call, cheaper than making every upload restart the bot.
        """
        await emoji_registry.load(self)

    async def close(self) -> None:
        self._reload_emoji.cancel()
        self.voice_sync.close()
        self.guild_queues.close()
        self.watchdog.stop()
        await self.rabbit_gateway.close()
        await super().close()
