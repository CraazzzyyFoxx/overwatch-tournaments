"""A mix's Discord voice channels: which ones it uses, and moving its players between them.

discord-service does the moving. The mix itself, who may write it and the players' Discord links are
``CustomGameService``'s.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.services.discord_client import DiscordClient
from shared.services.discord_errors import DiscordError
from src.domain.balancer.result_serializer import as_lobby_document
from src.domain.mix_lobbies import seated_teams
from src.domain.mix_voice import LobbyVoice, MixVoiceConfig, VoicePlan, plan_move, report, snowflake, voice_config_from
from src.services.custom_game import CustomGameService, _lobby_players, custom_game_service

__all__ = ("MixVoiceService", "mix_voice_service")


class MixVoiceService:
    def __init__(self, *, mixes: CustomGameService = custom_game_service) -> None:
        self.mixes = mixes

    async def voice_config(self, session: AsyncSession, workspace_id: int) -> MixVoiceConfig:
        """The workspace's guild, voice category and general voices, in one read."""
        row = await self.mixes.workspace_configs.config_with_guild(session, workspace_id)
        return voice_config_from(row[0], row[1]) if row is not None else MixVoiceConfig(None, None, frozenset())

    async def set_voice_channels(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        custom_game_id: int,
        general_voice_channel_id: int | None,
        lobbies: Sequence[tuple[int, int | None, int | None]],
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> models.CustomGame:
        """The mix's own voices: the general one, and the two of every listed lobby."""
        game = await self.mixes._writable(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
        )
        game.general_voice_channel_id = general_voice_channel_id
        for lobby_index, team1, team2 in lobbies:
            lobby = await self.mixes._lobby(session, game, lobby_index)
            lobby.team1_voice_channel_id = team1
            lobby.team2_voice_channel_id = team2
        await session.flush()
        return game

    async def voice_options(
        self,
        session: AsyncSession,
        *,
        discord: DiscordClient,
        workspace_id: int,
        custom_game_id: int,
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> dict[str, Any]:
        """The voices this mix may pick: the category's general and team voices, with the bot's gaps."""
        await self.mixes._writable(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
            lock=False,
        )
        voice = await self.voice_config(session, workspace_id)
        out: dict[str, Any] = {
            "category_id": voice.category_id,
            "category_missing_permissions": None,
            "general": [],
            "team": [],
            "error": None,
        }
        if voice.guild_id is None or voice.category_id is None:
            return out
        try:
            channels = await discord.guild_channels(voice.guild_id)
        except DiscordError as exc:
            return {**out, "error": str(exc)}
        category = next((c for c in channels if c["type"] == "category" and c["id"] == voice.category_id), None)
        if category is None:
            return {**out, "error": "category_not_found"}
        voices = [c for c in channels if c["type"] == "voice" and c.get("category_id") == voice.category_id]
        picked = [
            {"id": c["id"], "name": c["name"], "missing_permissions": c.get("missing_permissions")} for c in voices
        ]
        return {
            **out,
            "category_missing_permissions": category.get("missing_permissions"),
            "general": [c for c in picked if c["id"] in voice.general_ids],
            "team": [c for c in picked if c["id"] not in voice.general_ids],
        }

    async def _voice_lobbies(
        self, session: AsyncSession, game: models.CustomGame, lobby_index: int | None
    ) -> list[models.CustomGameLobby]:
        if lobby_index is not None:
            return [await self.mixes._lobby(session, game, lobby_index)]
        return list(await self.mixes.lobbies.list_for_game(session, game.id))

    async def _voice_setup(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        custom_game_id: int,
        actor_user_id: int,
        actor_is_superuser: bool,
    ) -> tuple[models.CustomGame, MixVoiceConfig]:
        game = await self.mixes._writable(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
            lock=False,
        )
        config = await self.voice_config(session, workspace_id)
        if config.guild_id is None or config.category_id is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="voice_not_configured")
        return game, config

    @staticmethod
    async def _ask_discord(
        discord: DiscordClient,
        config: MixVoiceConfig,
        *,
        moves: Sequence[Mapping[str, str]],
        drain: Mapping[str, Any] | None,
    ) -> list[dict[str, Any]]:
        try:
            return await discord.voice_move(config.guild_id, category_id=config.category_id, moves=moves, drain=drain)
        except DiscordError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="discord_unavailable") from exc

    async def voice_move(
        self,
        session: AsyncSession,
        *,
        discord: DiscordClient,
        workspace_id: int,
        custom_game_id: int,
        lobby_index: int | None,
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> dict[str, Any]:
        """Every seated player of the lobby (or of every lobby) into their team's voice."""
        game, config = await self._voice_setup(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
        )
        lobbies = await self._voice_lobbies(session, game, lobby_index)
        shaped = [
            LobbyVoice(
                lobby.lobby_index,
                seated_teams(lobby.balance_result_json, lobby.selected_variant_index),
                (snowflake(lobby.team1_voice_channel_id), snowflake(lobby.team2_voice_channel_id)),
            )
            for lobby in lobbies
        ]
        member_ids = [member for lobby in shaped for team in lobby.teams for member in team]
        plan = plan_move(config, shaped, await self.mixes.discord_links(session, member_ids))
        results = await self._ask_discord(discord, config, moves=plan.moves, drain=None) if plan.moves else []
        # The board's own seats: every seat's uuid resolves in its document's player map, named as the game names
        # the member now; a member who has left keeps the name the balance stored.
        stored = {
            int(uuid): str(player.get("name"))
            for lobby in lobbies
            for uuid, player in _lobby_players(as_lobby_document(lobby.balance_result_json)).items()
            if str(uuid).isdigit() and isinstance(player, Mapping) and player.get("name")
        }
        names = {**stored, **await self.mixes._seat_names(session, game, stored)}
        return report(plan, results, names)

    async def voice_return(
        self,
        session: AsyncSession,
        *,
        discord: DiscordClient,
        workspace_id: int,
        custom_game_id: int,
        lobby_index: int | None,
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> dict[str, Any]:
        """Everyone in the lobby's team voices (players or not) back into the mix's general voice."""
        game, config = await self._voice_setup(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
        )
        general = snowflake(game.general_voice_channel_id)
        if general is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="general_voice_not_configured")
        if general not in config.general_ids:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="general_voice_outside_category")
        sources = [
            channel
            for lobby in await self._voice_lobbies(session, game, lobby_index)
            for channel in (snowflake(lobby.team1_voice_channel_id), snowflake(lobby.team2_voice_channel_id))
            if channel is not None and channel not in config.general_ids
        ]
        if not sources:
            return {"moved": 0, "results": []}
        results = await self._ask_discord(
            discord, config, moves=[], drain={"channel_ids": sources, "to_channel_id": general}
        )
        return report(VoicePlan(moves=[], rows=[], member_by_discord={}), results, {})


mix_voice_service = MixVoiceService()
