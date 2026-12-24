"""Answers card buttons, the seat form, and the ``/mix`` and ``/session`` commands.

One listener for every button the bot ever sent, keyed by ``custom_id``
rather than by a per-message view: cards outlive restarts and deploys, and a
DM fan-out would otherwise leave a view in memory for every message. A modal
is routed the same way -- its ``custom_id`` is the action it submits
(``owt:mix.seat_set:42-overwatch``), so no ``discord.ui.Modal`` has to stay in memory
between opening the form and reading it back.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import discord
from discord import app_commands
from discord.ext import commands
from loguru import logger

from shared.domain.mix_lobby import LOBBY_LETTERS
from src.interactions import copy
from src.interactions.actions import is_ours, parse_custom_id
from src.interactions.cards import modal_fields
from src.interactions.dispatcher import MIX_HOSTED_SUBJECT, MIX_OPEN_SUBJECT

if TYPE_CHECKING:
    from src.bot import LogCollectorBot

#: Interaction types this cog answers: a component click, and the submit of a
#: form one of those clicks opened.
_ROUTED = (discord.InteractionType.component, discord.InteractionType.modal_submit)


def _slash(key: str, **values: str) -> app_commands.locale_str:
    """``copy``'s Russian as Discord's default, the rest through :class:`SlashTranslator`."""
    return app_commands.locale_str(copy.text("ru", key, **values), key=key, values=values)


class SlashTranslator(app_commands.Translator):
    """Slash command copy in each client language, as ``copy.locale_of`` picks it.

    Only a sync reads it (``src.tools.sync_commands``): Discord stores the
    localisations with the command, the running bot never translates.
    """

    async def translate(
        self, string: app_commands.locale_str, locale: discord.Locale, context: app_commands.TranslationContextTypes
    ) -> str | None:
        key = string.extras.get("key")
        language = copy.locale_of(locale)
        if key is None or language == "ru":
            return None
        return copy.text(language, key, **string.extras["values"])


#: ``/mix move|return`` run one lobby or the lot; a mix with one lobby still reads "Лобби A".
_LOBBY_CHOICES = [
    app_commands.Choice(name=_slash("slash_all_lobbies"), value="all"),
    *(
        app_commands.Choice(name=_slash("slash_lobby", letter=letter), value=str(index))
        for index, letter in enumerate(LOBBY_LETTERS)
    ),
]


class InteractionsCog(commands.Cog):
    mix = app_commands.Group(name="mix", description=_slash("slash_mix"), guild_only=True)

    def __init__(self, bot: LogCollectorBot) -> None:
        self._dispatcher = bot.action_dispatcher

    @commands.Cog.listener()
    async def on_interaction(self, interaction: discord.Interaction) -> None:
        if interaction.type not in _ROUTED:
            return
        data = interaction.data or {}
        value = data.get("custom_id")
        if not is_ours(value):
            return
        parsed = parse_custom_id(value)
        try:
            if parsed is None:
                # Ours, but an action since retired or a mangled target: answer
                # rather than let Discord show "This interaction failed".
                locale = copy.locale_of(interaction.locale)
                await interaction.response.send_message(copy.text(locale, "expired_button"), ephemeral=True)
                return
            # A form submit sends what was filled in; a button sends nothing.
            fields = modal_fields(data) if interaction.type is discord.InteractionType.modal_submit else {}
            await self._dispatcher.handle(interaction, *parsed, fields)
        except discord.HTTPException as exc:
            # Typically a click that reached us after Discord's 3-second window:
            # nothing ran, and the clicker can press again.
            logger.warning(f"Could not answer Discord interaction {value}: {exc!r}")

    @app_commands.command(name="session", description=_slash("slash_session"))
    @app_commands.describe(day=_slash("slash_session_day"), share=_slash("slash_session_share"))
    async def session(self, interaction: discord.Interaction, day: str | None = None, share: bool = False) -> None:
        await self._dispatcher.show_session(interaction, day, share)

    @session.autocomplete("day")
    async def _session_days(self, interaction: discord.Interaction, current: str) -> list[app_commands.Choice[str]]:
        return await self._dispatcher.session_choices(interaction, current)

    @mix.command(name="seat", description=_slash("slash_seat"))
    @app_commands.describe(mix=_slash("slash_seat_option"))
    async def seat(self, interaction: discord.Interaction, mix: int | None = None) -> None:
        """The seat panel without a card to click it from -- same reply, same buttons."""
        await self._dispatcher.show_mix_seat(interaction, mix)

    @seat.autocomplete("mix")
    async def _open_mixes(self, interaction: discord.Interaction, current: str) -> list[app_commands.Choice[int]]:
        return await self._dispatcher.mix_choices(interaction, current, MIX_OPEN_SUBJECT)

    @mix.command(name="move", description=_slash("slash_move"))
    @app_commands.describe(mix=_slash("slash_mix_option"), lobby=_slash("slash_lobby_option"))
    @app_commands.choices(lobby=_LOBBY_CHOICES)
    async def move(self, interaction: discord.Interaction, mix: int, lobby: app_commands.Choice[str]) -> None:
        await self._dispatcher.run_voice(interaction, "voice.move", mix, lobby.value)

    @mix.command(name="return", description=_slash("slash_return"))
    @app_commands.describe(mix=_slash("slash_mix_option"), lobby=_slash("slash_lobby_option"))
    @app_commands.choices(lobby=_LOBBY_CHOICES)
    async def return_voice(self, interaction: discord.Interaction, mix: int, lobby: app_commands.Choice[str]) -> None:
        await self._dispatcher.run_voice(interaction, "voice.return", mix, lobby.value)

    @move.autocomplete("mix")
    @return_voice.autocomplete("mix")
    async def _hosted_mixes(self, interaction: discord.Interaction, current: str) -> list[app_commands.Choice[int]]:
        return await self._dispatcher.mix_choices(interaction, current, MIX_HOSTED_SUBJECT)
