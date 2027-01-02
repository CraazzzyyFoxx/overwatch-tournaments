"""A mix's Discord messages: what its cards say and the rows that post them.

Every message is a ``discord_message`` row under the mix's subject, rendered by discord-service from
``MixDiscordService.discord_view``; nothing here calls Discord. The mix itself, who may write it and its channel
binding are ``CustomGameService``'s.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import http_status as status
from shared.core.enums import MixParticipation, MixRoleSelectionMode, MixSelfSignup
from shared.core.errors import BaseAPIException as HTTPException
from shared.disciplines import DISCIPLINES, rated_role_codes
from shared.domain.mix_lobby import LOBBY_LETTERS
from shared.repository.discord_message import LIVE_STATUSES
from shared.schemas.events import DiscordCommandEvent
from shared.services import discord_messages
from shared.services.discord_messages import SIGNUP_SLOT, SUMMARY_SLOT, lineup_slot, mix_subject
from shared.services.member_rank import MIX_ORDER
from src.domain.balancer.result_serializer import as_lobby_document
from src.domain.mix_lobbies import lobby_state, seated_member_ids
from src.services.custom_game import (
    _TERMINAL,
    CustomGameService,
    _lobby_players,
    _uniq,
    custom_game_service,
    mix_channel_id,
    points_per_win,
)

__all__ = ("MixDiscordService", "mix_discord_service")


class MixDiscordService:
    def __init__(self, *, mixes: CustomGameService = custom_game_service) -> None:
        self.mixes = mixes

    async def _named_players(
        self, session: AsyncSession, game: models.CustomGame, players: Mapping[str, Any]
    ) -> dict[str, Any]:
        """A lineup document's ``players`` map with each seat's ``name`` replaced by ``_seat_names``; copied, the
        stored balance keeps the names it was balanced under (seat uuids are workspace member ids)."""
        names = await self.mixes._seat_names(session, game, (int(uuid) for uuid in players if str(uuid).isdigit()))
        return {
            uuid: {**seat, "name": names[int(uuid)]}
            if isinstance(seat, Mapping) and str(uuid).isdigit() and int(uuid) in names
            else seat
            for uuid, seat in players.items()
        }

    @staticmethod
    def _board_url(board_url_base: str, custom_game_id: int) -> str:
        return f"{board_url_base.rstrip('/')}/balancer/mix/{custom_game_id}"

    async def discord_view(
        self,
        session: AsyncSession,
        custom_game_id: int,
        lineups: Sequence[tuple[int, int]],
        *,
        board_url_base: str,
    ) -> dict[str, Any]:
        """What discord-service renders this mix's cards from (``rpc.balancer.custom.discord_view``).

        The bot owns every card; this answers the facts only the balancer's
        tables hold: the signup roster, and one entry per ``(lobby_index,
        match_number)`` lineup the bot is about to post or re-render -- the
        match number is the one in the row's slot, so a card keeps announcing
        the match it was posted for. Roles travel as codes of ``discipline``,
        whose module the bot reads their names and icons from; the signup facts
        also carry each lobby's stage and who is away (spec §12.1).
        """
        game = await self.mixes.games.get(session, custom_game_id)
        if game is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Custom game not found")
        activity = await self.mixes.mix_rounds.activity_for_lobbies(session, game.id)
        lobbies = {lobby.lobby_index: lobby for lobby in await self.mixes.lobbies.list_for_game(session, game.id)}
        # The host's knob, resolved: the card promises what recording this
        # match will actually move. ``0`` is "off", and off prints nothing.
        points = points_per_win(await self.mixes.host_config(session, game.host_user_id), game.discipline) or None
        evening = await self.mixes.evening(session, game)
        return {
            "custom_game_id": game.id,
            "workspace_id": game.workspace_id,
            "status": game.status,
            "board_url": self._board_url(board_url_base, game.id),
            "discipline": game.discipline,
            "signup": await self._signup_view(session, game, list(lobbies.values())),
            "lineups": [
                await self._lineup_view(
                    session,
                    game,
                    lobbies.get(lobby_index),
                    lobby_index=lobby_index,
                    match_number=match_number,
                    matches_recorded=activity.get(lobby_index, (0, None))[0],
                    points_per_win=points,
                )
                for lobby_index, match_number in lineups
            ],
            # The finished evening, named without the ``#tag``. A channel is public: no ranker amount here either.
            "summary": None
            if evening is None
            else {
                "matches": evening["matches"],
                "players": [
                    {
                        "name": player["display"]["name"],
                        "games": player["games"],
                        "wins": player["wins"],
                        "rank_change": player["rank_change"],
                    }
                    for player in evening["players"]
                ],
            },
        }

    async def _signup_view(
        self, session: AsyncSession, game: models.CustomGame, lobbies: Sequence[models.CustomGameLobby]
    ) -> dict[str, Any]:
        """The signup card's facts as the mix stands right now.

        Rebuilt from current state on every render rather than kept anywhere:
        the card is the mix's roster seen from a channel, and the roster is the
        only copy of it. Names resolve exactly as the balancer resolves them.
        """
        roster = list(await self.mixes.roster.list_for_game(session, game.id))
        stored = await self.mixes.player_roles.roles_for_players(session, [row.id for row in roster])
        members = await self.mixes.load_roster(
            session,
            workspace_id=game.workspace_id,
            provider=DISCIPLINES[game.discipline].identity_provider,
            member_ids=[row.workspace_member_id for row in roster],
        )
        provider = DISCIPLINES[game.discipline].identity_provider
        host_names = await self.mixes.hosts(session, game.workspace_id, [game.host_user_id], provider=provider)
        # The numbers the balancer will balance them at: the host's own book
        # above the workspace canon (``MIX_ORDER``), as in ``balance``.
        resolved = await self.mixes.ranks.resolve(
            session,
            workspace_id=game.workspace_id,
            discipline=game.discipline,
            members={member.member_id: member.player_id for member in members.values()},
            roles=list(rated_role_codes(game.discipline)),
            order=MIX_ORDER,
            author_user_id=game.host_user_id,
            grid=await self.mixes.grid(session, game),
        )
        players = []
        for row in roster:
            member_id = row.workspace_member_id
            member = members.get(member_id)
            # The card names people as the mix's game does, without the ``#tag``.
            name = member.display.name if member else None
            roles = stored.get(row.id, []) if row.role_selection_mode == MixRoleSelectionMode.EXPLICIT else None
            ranks = {
                role: found.value
                for role in rated_role_codes(game.discipline)
                if (found := resolved.get((member_id, role))) is not None and found.value is not None
            }
            # The role they come for: the first they named or -- playing
            # anything -- their best. An explicit empty order plays nothing.
            if roles is None:
                role = max(ranks, key=ranks.__getitem__, default=None)
            else:
                role = roles[0] if roles else None
            players.append(
                {
                    "name": name or f"player-{member_id}",
                    # Only Full Flex is flex; everyone else counts on their own role.
                    "role": "flex" if row.is_flex else role,
                    "benched": row.participation == MixParticipation.BENCHED,
                    "rank": ranks.get(role) if role else None,
                    "away": row.away,
                }
            )
        # When the mix or its roster last changed: the card's "updated" stamp,
        # stable across re-renders of an unchanged mix so the bot can skip them.
        moments = [game.updated_at or game.created_at, *(row.updated_at or row.created_at for row in roster)]
        updated_at = max((moment for moment in moments if moment is not None), default=None) or datetime.now(UTC)
        return {
            "mix_name": game.name,
            "host_name": host_names.get(game.host_user_id),
            "self_signup": game.self_signup,
            "status": game.status,
            "lobby_count": game.lobby_count,
            "starts_at": game.starts_at.isoformat() if game.starts_at else None,
            "players": players,
            "lobbies": await self._lobby_stages(session, game.id, lobbies),
            "updated_at": updated_at.isoformat(),
        }

    async def _lobby_stages(
        self, session: AsyncSession, custom_game_id: int, lobbies: Sequence[models.CustomGameLobby]
    ) -> list[dict[str, Any]]:
        """Each lobby's stage for the signup card (spec §12.1 R3-4), derived as the detail read derives it
        (``lobby_state``), with its clock: a live or pre-game match's start, else a live draft's first pick clock --
        the bot prints it for ``live`` and ``draft_live`` only. No pick count: a pick emits no mix fact."""
        live_ids = [lobby.live_encounter_id for lobby in lobbies if lobby.live_encounter_id is not None]
        started = await self.mixes.lobbies.live_started_at(session, live_ids)
        pregame = await self.mixes.lobbies.pregame_ids(session, live_ids)
        drafts = await self.mixes.draft_lobbies(session, custom_game_id)
        first_picks = (
            await self.mixes.drafts.first_clock_starts(session, [entry[0] for entry in drafts.values()])
            if drafts
            else {}
        )
        stages: list[dict[str, Any]] = []
        for lobby in sorted(lobbies, key=lambda row: row.lobby_index):
            draft = drafts.get(lobby.lobby_index)
            if lobby.live_encounter_id is not None:
                since = started.get(lobby.live_encounter_id)
            else:
                since = first_picks.get(draft[0]) if draft is not None else None
            stages.append(
                {
                    "lobby_index": lobby.lobby_index,
                    "state": lobby_state(
                        lobby.balance_result_json,
                        lobby.selected_variant_index,
                        lobby.live_encounter_id,
                        lobby.live_encounter_id in pregame,
                        draft[1] if draft is not None else None,
                    ),
                    "live_started_at": since.isoformat() if since is not None else None,
                }
            )
        return stages

    async def signup_post(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        custom_game_id: int,
        self_signup: str,
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> tuple[int, list[DiscordCommandEvent]]:
        """Open signup, retire the previous card and claim the one that replaces it.

        The mode is written HERE rather than left to a separate call: a card in
        the channel whose buttons answer ``signup_closed`` is the one outcome
        nobody wants, and the column -- not the card -- is what admits a player.

        A mix has ONE signup card: a second one would count a roster nobody
        updates any more, so every live ``signup`` message of this mix is marked
        for deletion in the same transaction that claims the new one. Queueing
        is the RPC layer's job (it owns the transaction), so this returns the
        commands in the order they must reach the outbox -- the deletes first,
        so the channel never holds two cards at once. The claimed row carries no
        card: discord-service renders it from :meth:`discord_view`.
        """
        game = await self.mixes._writable(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
        )
        # Resolved before the write: posting nowhere and silently opening signup
        # would leave the host believing the channel has a card.
        channel_id = await self.discord_channel_id(session, workspace_id, game.discipline)
        if channel_id is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Discord channel not configured")
        try:
            game.self_signup = MixSelfSignup(self_signup).value
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="invalid self_signup") from exc
        await session.flush()
        subject = mix_subject(game.id)
        commands = await discord_messages.delete_commands(
            session,
            await discord_messages.repository.for_subject(session, subject, slot=SIGNUP_SLOT, statuses=LIVE_STATUSES),
        )
        posted = await discord_messages.send_command(
            session,
            subject=subject,
            slot=SIGNUP_SLOT,
            kind="mix.signup",
            workspace_id=workspace_id,
            channel_id=channel_id,
        )
        if posted is not None:
            commands.append(posted)
        return channel_id, commands

    async def summary_post(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        custom_game_id: int,
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> tuple[int, list[DiscordCommandEvent]]:
        """Claim the finished mix's summary for its channel, in place of the one already there.

        One message, like the signup card: a posted one is deleted first and the new one goes to the bottom of the
        channel. A click while the previous one is still on its way claims nothing -- the mix row is locked, so of two
        clicks at once the second sees the first one's row. discord-service renders it from :meth:`discord_view`.
        """
        game = await self.mixes._writable(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
            finished=True,
        )
        if await self.mixes.evening(session, game) is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="no_matches")
        channel_id = await self.discord_channel_id(session, workspace_id, game.discipline)
        if channel_id is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Discord channel not configured")
        subject = mix_subject(game.id)
        rows = await discord_messages.repository.for_subject(
            session, subject, slot=SUMMARY_SLOT, statuses=LIVE_STATUSES
        )
        if any(discord_messages.effective_status(row) == "pending" for row in rows):
            return channel_id, []
        commands = await discord_messages.delete_commands(session, rows)
        posted = await discord_messages.send_command(
            session,
            subject=subject,
            slot=SUMMARY_SLOT,
            kind="mix.summary",
            workspace_id=workspace_id,
            channel_id=channel_id,
        )
        if posted is not None:
            commands.append(posted)
        return channel_id, commands

    async def delete_discord_post(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        custom_game_id: int,
        post_id: int,
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> tuple[models.CustomGame, list[DiscordCommandEvent]]:
        """Take one of this mix's Discord messages down, by its row.

        ``discord_message`` is one table for the whole platform, so the row has
        to carry this mix's subject: an id belonging to another mix -- or to a
        notification -- is a 404 here rather than a message this host gets to
        delete. Clicking twice is harmless: a row already on its way out yields
        no command.
        """
        game = await self.mixes._writable(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
        )
        row = await discord_messages.repository.get(session, post_id)
        if row is None or row.subject != mix_subject(game.id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Discord post not found")
        commands = await discord_messages.delete_commands(session, [row])
        await session.flush()
        return game, commands

    async def discord_channel_id(self, session: AsyncSession, workspace_id: int, discipline: str) -> int | None:
        """The channel a mix of ``discipline`` posts to (:func:`mix_channel_id`): the workspace's choice, never the
        mix's own.

        Kept in the workspace balancer config blob
        (``balancer.workspace_config.config_json``) next to the other
        workspace-scoped mix knobs.
        """
        config = await self.mixes.workspace_configs.get_by_workspace(session, workspace_id)
        return mix_channel_id(config.config_json if config is not None else None, discipline)

    async def discord_mentions(self, session: AsyncSession, member_ids: Sequence[int]) -> list[str]:
        """The Discord ids of those members who linked an account, in ``member_ids`` order."""
        links = await self.mixes.discord_links(session, member_ids)
        return [links[member_id] for member_id in _uniq(member_ids) if member_id in links]

    async def discord_lineup(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        custom_game_id: int,
        lobby_index: int = 0,
        variant_index: int,
        actor_user_id: int,
        actor_is_superuser: bool = False,
    ) -> tuple[int, list[DiscordCommandEvent]]:
        """The channel to post to plus the command that posts one lobby's lineup.

        The row it will become is claimed here (``slot='lineup:<lobby>:<match>'``),
        so the mix page can show the post and the host can take it down again;
        publishing is the RPC layer's job -- that is where the broker is -- so
        this returns the command. The row carries no card: discord-service
        renders the matchup from :meth:`discord_view` -- the lobby's shown option,
        which the pager keeps the same for everyone, so ``variant_index`` (the
        option on the host's screen) only has to exist -- and takes the voice
        buttons off the lobby's older cards itself.
        """
        game = await self.mixes._writable(
            session,
            workspace_id=workspace_id,
            custom_game_id=custom_game_id,
            actor_user_id=actor_user_id,
            actor_is_superuser=actor_is_superuser,
        )
        channel_id = await self.discord_channel_id(session, workspace_id, game.discipline)
        if channel_id is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Discord channel not configured")
        lobby = await self.mixes._lobby(session, game, lobby_index)
        result = as_lobby_document(lobby.balance_result_json)
        variants = result.get("variants") if isinstance(result, dict) else None
        if not isinstance(variants, list) or not (0 <= variant_index < len(variants)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balance option not found")
        variant = variants[variant_index]
        if not isinstance(variant, Mapping):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balance option not found")
        # Per lobby: two lobbies keep two paces, so "game 5" in one is not
        # "game 5" in the other.
        activity = await self.mixes.mix_rounds.activity_for_lobbies(session, game.id)
        command = await discord_messages.send_command(
            session,
            subject=mix_subject(game.id),
            # One row per lineup the mix posts: the lobby it belongs to and the
            # match it announces, which is what the page labels the post with.
            slot=lineup_slot(lobby_index, activity.get(lobby_index, (0, None))[0] + 1),
            kind="mix.lineup",
            workspace_id=workspace_id,
            channel_id=channel_id,
        )
        return channel_id, [] if command is None else [command]

    async def _lineup_view(
        self,
        session: AsyncSession,
        game: models.CustomGame,
        lobby: models.CustomGameLobby | None,
        *,
        lobby_index: int,
        match_number: int,
        matches_recorded: int,
        points_per_win: int | None,
    ) -> dict[str, Any]:
        """One lineup card's facts: the lobby's shown option as it stands right now.

        ``current`` is false -- and the bot leaves that card as it is -- once the
        match it announces is recorded (the next shuffle belongs to the next
        post, not to the played card), when the lobby or its shown option is
        gone, and for a finished mix, which keeps its cards as they ended.
        """
        out: dict[str, Any] = {
            "lobby_index": lobby_index,
            "match_number": match_number,
            "current": False,
            "variant": None,
            "players": None,
            "team_names": None,
            "next_map": None,
            "map_image": None,
            "lobby_code": None,
            "points_per_win": None,
            "lobby_label": None,
            "mention_user_ids": [],
            "voice_target": f"{game.id}-{lobby_index}",
        }
        if game.status in _TERMINAL or lobby is None or match_number <= matches_recorded:
            return out
        result = as_lobby_document(lobby.balance_result_json)
        variants = result.get("variants") if isinstance(result, dict) else None
        index = lobby.selected_variant_index
        if (
            not isinstance(variants, list)
            or not (0 <= index < len(variants))
            or not isinstance(variants[index], Mapping)
        ):
            return out
        # A game with one competitive map plays every match on it; otherwise the card names the rolled map.
        row = await self.mixes.maps.sole_competitive_map(session, discipline=game.discipline)
        if row is None and lobby.next_map_id is not None:
            # The card names the mode next to the map.
            row = await self.mixes.maps.get_map_with_mode(session, lobby.next_map_id, discipline=game.discipline)
        next_map: list[str | None] | None = None
        map_image: str | None = None
        if row is not None:
            next_map = [row.name, row.parent.name if row.parent is not None else None]
            map_image = row.image_path or None
        team_names = await self.mixes._lobby_team_names(session, game.id, lobby_index)
        return {
            **out,
            "current": True,
            "variant": variants[index],
            "players": await self._named_players(session, game, _lobby_players(result)),
            "team_names": {str(team): name for team, name in team_names.items()},
            "next_map": next_map,
            "map_image": map_image,
            "lobby_code": lobby.lobby_code,
            "points_per_win": points_per_win,
            # Every lobby posts into the same channel, so a multi-lobby mix says
            # which one this lineup is; a one-lobby mix has nothing to qualify.
            "lobby_label": LOBBY_LETTERS[lobby_index] if game.lobby_count > 1 else None,
            # Everyone this matchup seats, so the lobby hears about it.
            "mention_user_ids": await self.discord_mentions(
                session, sorted(seated_member_ids(lobby.balance_result_json, index))
            ),
        }


mix_discord_service = MixDiscordService()
