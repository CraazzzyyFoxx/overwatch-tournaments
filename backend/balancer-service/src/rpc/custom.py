"""Pickup mixes over typed RPC.

``rpc.balancer.custom.{create,list,get,rename,set_start,update_roster,update_player,set_participation,set_lobby_count,
balance,set_team_names,set_next_map,set_variant_index,
post_discord,post_signup,post_summary,delete_discord_post,discord_view,set_voice_channels,voice_options,voice_move,voice_return,
transfer_host,add_co_host,remove_co_host,swap_seats,set_captain,start_match,cancel_match,record_outcome,
match_history,undo_match,rotation,stats,player_record,close,delete,hard_delete,
self_get,self_current,self_join,self_leave,self_update,self_away,set_self_service,set_ban_preset,set_draft_settings,
draft_seed,draft_split,draft_captain,draft_add_player,open_active,hosted_active}``.

Writes require ``actor`` to be the host, a co-host or a superuser, and an API key its ``custom_game.*`` scope besides
(``_require_mix``); the per-mix check lives in ``CustomGameService._writable``. The reads (``list``, ``get``, ``stats``,
``match_history``, ``rotation``) need no account -- a mix board is read out to a
lobby -- unless the community is hidden: then only its members read its mixes.
An outsider gets an empty ``list`` and ``stats``, and the 404 of a missing mix
from the rest (``_gate_community``).
``hard_delete`` additionally requires workspace admin
(``_require_workspace_admin``). Every request body is validated by a
Pydantic model in ``src.schemas.custom_game`` before it reaches a use case --
nothing here hand-parses a dict.

The seven ``self_*`` subjects are the PLAYER's own surface: they are gated by
``mix_self_policy`` inside the service rather than by ``_require_mix``, because
whoever is joining may not be a workspace member yet. A hidden community's are
its members' only on the site, and anybody's through the bot (``_self_workspace``).
``workspace_id`` is
optional on them -- the bot knows only a ``custom_game_id`` -- and when present
must match the mix's own. ``self_current`` is the exception that requires it:
it finds the mix itself, the workspace's open one the player is on the roster of.

Every Discord message this service sends is a ``discord_message`` row
(``shared.services.discord_messages``) filed under the mix's subject
(``mix:<id>``): the signup card in slot ``signup``, one row per lineup in slot
``lineup:<lobby>:<match>``, a finished mix's summary in slot ``summary``. The mix page reads them back as ``discord_posts``,
the host takes one down with ``delete_discord_post``, and deleting the mix
deletes all of them. Commands for the bot are queued through the outbox
(``discord_messages.enqueue``) INSIDE the handler's transaction, so a rolled
back write queues nothing. A claimed row carries no card: discord-service
renders every card itself from ``discord_view`` -- internal, no route, no
identity, the bot is its only caller -- and keeps the live ones in step with
the board on the ``emit_pickup_mix_changed`` fact every write emits. The bot
writes the row's outcome itself, so nothing answers back here.
"""

from __future__ import annotations

import copy
from datetime import datetime
from typing import Any, TypeVar

from faststream.rabbit import RabbitMessage
from pydantic import BaseModel, ValidationError

from shared.core import http_status as status
from shared.core.enums import MixRatingMode, MixRoleSelectionMode
from shared.core.errors import BaseAPIException as HTTPException
from shared.disciplines import DISCIPLINES, rated_role_codes
from shared.domain.custom_game_round import winner_slot
from shared.rpc.common import optional_actor, q_workspace_id
from shared.rpc.identity import credential_type, ensure_workspace_permission
from shared.rpc.query import build_query_model
from shared.schemas.identity import PersonDisplayRead
from shared.schemas.role import RoleRef
from shared.schemas.roster_slots import RosterShapeRead
from shared.services import discord_messages
from shared.services.discord_client import DiscordClient
from shared.services.discord_messages import mix_subject
from shared.services.member_rank import MIX_ORDER
from shared.services.ontology import workspace_discipline
from shared.services.pickup_mix_realtime import emit_pickup_mix_changed
from shared.services.tournament.visibility import ensure_workspace_viewable, workspace_viewable
from shared.services.user_cache import ACHIEVEMENTS, invalidate_after_commit
from src.core import db
from src.core.config import config
from src.domain.balancer.result_serializer import as_lobby_document
from src.domain.bot_lobby import PARTY_TTL
from src.domain.mix_lobbies import current_lobbies, lobby_state, with_captains
from src.domain.mix_voice import snowflake
from src.rpc import _common as c
from src.schemas import custom_game as schemas
from src.schemas import custom_game_read as reads
from src.services.bot_lobby import bot_lobby_service
from src.services.custom_game import custom_game_service, mix_channel_id, points_per_win, rating_mode
from src.services.mix_discord import mix_discord_service
from src.services.mix_draft import mix_draft_service
from src.services.mix_voice import mix_voice_service

_SF = db.async_session_maker
#: Map thumbnails a list row carries; ``maps_count`` says how many more were played.
_LIST_MAPS = 4

_Body = TypeVar("_Body", bound=BaseModel)


def _int(data: dict[str, Any], key: str) -> int:
    body = c.payload(data)
    raw = body.get(key, data.get(key))
    try:
        return int(raw)
    except TypeError, ValueError:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"{key} is required") from None


def _opt_int(data: dict[str, Any], key: str) -> int | None:
    body = c.payload(data)
    raw = body.get(key, data.get(key))
    if raw is None:
        raw = c.q1(data, key)
    if raw is None:
        return None
    try:
        return int(raw)
    except TypeError, ValueError:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"{key} is required") from None


def _opt_snowflake(value: str | None) -> int | None:
    return int(value) if value is not None else None


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


#: Moving people waits on Discord's per-member rate limit: seconds, not milliseconds.
_VOICE_RPC_TIMEOUT = 30.0


def _voice_discord(broker: Any) -> DiscordClient:
    """discord-service only: voice lives in the bot's cache, and this service holds no bot token."""
    return DiscordClient(broker=broker, rpc_timeout=_VOICE_RPC_TIMEOUT)


async def _voice_workspace_id(session: Any, data: dict[str, Any], custom_game_id: int) -> int:
    """The path's workspace, or -- for the bot, which names only the mix -- the mix's own."""
    workspace_id = _opt_int(data, "workspace_id")
    if workspace_id is not None:
        return workspace_id
    game = await custom_game_service.games.get(session, custom_game_id)
    if game is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Custom game not found")
    return game.workspace_id


def _game_id(data: dict[str, Any]) -> int:
    body = c.payload(data)
    raw = body.get("custom_game_id", data.get("custom_game_id", body.get("id", data.get("id"))))
    try:
        return int(raw)
    except TypeError, ValueError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="custom_game_id is required"
        ) from None


def _body(schema: type[_Body], data: dict[str, Any]) -> _Body:
    """Validate the gateway body, reporting a schema error as a 422.

    One boundary for every write here: an unknown key, a wrong type or a
    string where a boolean belongs is rejected before a use case sees it.
    """
    try:
        return schema.model_validate(c.payload(data))
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=[{"loc": list(error["loc"]), "msg": error["msg"]} for error in exc.errors()],
        ) from exc


async def _gate_community(session: Any, user: Any, workspace_id: int) -> None:
    """The 404 of a missing mix for whoever may not read this community's: an outsider of a hidden one."""
    await ensure_workspace_viewable(session, user, workspace_id, detail="Custom game not found")


async def _self_workspace(session: Any, data: dict[str, Any], user: Any) -> int | None:
    """The workspace a ``self_*`` call names, if any, once the caller may see the mix.

    Joining makes the caller a member: ungated, the site would let any account into a hidden community. The bot is let
    through -- its card stands in the community's own Discord, where a newcomer signs up before being a member. Told
    apart by the credential identity-service mints: ``/mix seat`` may name a workspace, as the site does.
    """
    if credential_type(user) != "discord":
        game = await custom_game_service.get(session, workspace_id=None, custom_game_id=_game_id(data))
        await _gate_community(session, user, game.workspace_id)
    return _opt_int(data, "workspace_id")


def _require_mix(user: Any, workspace_id: int, action: str) -> None:
    """A write stops at workspace membership; only ``create`` needs a role grant.

    Reads never come through here: they ask for membership only in a hidden
    community (``_gate_community``).

    ``create`` is the only action checked against the workspace-level
    permission: it has no existing game to hold a per-game grant, so the
    ``host``/``admin``/``owner`` role (``custom_game.create``) is the only gate
    available for starting a *new* mix.

    ``update``/``delete`` deliberately skip the coarse workspace permission:
    every mutating use case re-loads the game and re-checks host-or-co-host
    itself (``CustomGameService._writable``), which is the check that actually
    knows about co-hosts. Gating here too would 403 a co-host who holds only
    the plain ``member`` role before that check ever runs.

    An API key is the exception: hosting is its owner's standing, which the
    key's scopes say nothing about, so every action needs its
    ``custom_game.<action>`` scope on top (``is_mix_host`` asks the same where a
    mix's host is checked elsewhere).
    """
    c.require_member(user, workspace_id)
    if action == "create" or credential_type(user) == "api_key":
        ensure_workspace_permission(user, workspace_id, "custom_game", action)


def _require_workspace_admin(user: Any, workspace_id: int) -> None:
    """Workspace admin (or superuser), on top of the membership ``_require_mix`` settles.

    One write needs more than the host-or-co-host grant every other mix write
    checks: ``hard_delete``, which destroys the mix row and every match it ever
    recorded.
    """
    if not user.is_workspace_admin(workspace_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Workspace admin required")


def _dump_row(
    row: Any,
    member: Any | None,
    roles: list[str] | None,
    resolved: dict[tuple[int, str], Any],
    author_ranks: dict[tuple[int, str], int],
    current_lobby: int | None = None,
    *,
    discipline: str,
) -> reads.CustomGamePlayerRead:
    effective = {
        role: resolved[(row.workspace_member_id, role)]
        for role in rated_role_codes(discipline)
        if resolved.get((row.workspace_member_id, role)) is not None
        and resolved[(row.workspace_member_id, role)].value is not None
    }
    return reads.CustomGamePlayerRead(
        id=row.id,
        workspace_member_id=row.workspace_member_id,
        # ``players.user.id``: the sheet's live rank reads the player by it, since a game handle is no profile
        # slug (a Steam account id never resolves by name).
        player_id=getattr(member, "player_id", None),
        display_name=getattr(member, "display_name", None),
        display=member.display if member is not None else PersonDisplayRead(name=f"#{row.workspace_member_id}"),
        identity=getattr(member, "identity", None),
        sort_order=row.sort_order,
        # One field for the whole lineup state: must_play | pool | benched.
        participation=row.participation,
        # `explicit` means `roles` is the host's own ordered list, empty
        # included; `all_ranked` means it is `null` and every ranked role plays.
        role_selection_mode=row.role_selection_mode,
        is_flex=row.is_flex,
        away=row.away,
        # Where this player is right now, derived from the lobbies' selected
        # options: ``null`` means waiting for a seat. The host's pin is a
        # separate, durable wish the next balance honours.
        current_lobby=current_lobby,
        lobby_pin=row.lobby_pin,
        roles=[RoleRef(dimension=DISCIPLINES[discipline].rated_dimension.code, role=code) for code in roles]
        if roles is not None
        else None,
        # The ranks balance would actually use: host book > workspace canon > native.
        ranks={role: rank.value for role, rank in effective.items()},
        # Which of those three a value came from, so the sheet can say whether it
        # is showing this host's own number or the workspace's.
        rank_sources={role: rank.source for role, rank in effective.items()},
        # This host's own layer, separately: the sheet edits it directly, and
        # without it "my rank" would be indistinguishable from an inherited one.
        author_ranks={
            role: author_ranks[(row.workspace_member_id, role)]
            for role in rated_role_codes(discipline)
            if (row.workspace_member_id, role) in author_ranks
        },
    )


def _dump_settings(
    team_names: dict[int, str],
    host_config: Any,
    discipline: str,
    workspace_discord_channel_id: int | None,
) -> reads.CustomGameSettingsRead:
    """The mix's own settings, each one a stored fact rather than a config blob.

    Only ``team_names`` is actually the mix's. The rest are resolved reads the
    board would otherwise have to fetch from two more endpoints: what moves the
    host's ranks (``balancer.user_config``: the mode, and their points for this
    mix's game, which ``set_points_per_win`` writes back) and the channel the
    workspace posts this game's mixes to (whose editor lives in the workspace
    admin panel).
    """
    return reads.CustomGameSettingsRead(
        # 0 means the host turned rank adjustment off (or left it to the ranker); the wire says so with the
        # number rather than a null, since every renderer wants an integer.
        points_per_win=points_per_win(host_config, discipline),
        rating_mode=rating_mode(host_config),
        team_names={str(index): name for index, name in sorted(team_names.items())},
        workspace_discord_channel_id=snowflake(workspace_discord_channel_id),
    )


def _with_displays(document: Any, members: dict[int, Any]) -> Any:
    """Name each seat of a lineup document the way the mix's game does now: the solver stored ``name`` at balance
    time, and a handle's visibility may have changed since. Seat uuids are workspace member ids."""
    seats = document.get("players") if isinstance(document, dict) else None
    for uuid, seat in (seats or {}).items():
        member = members.get(int(uuid)) if str(uuid).isdigit() else None
        if member is not None and isinstance(seat, dict):
            seat["display"] = member.display
    return document


def _dump_bot_lobby(row: Any) -> reads.CustomGameBotLobbyRead | None:
    """The game bot's party for the lobby's live match: its join code, when its bot leaves, and the match id once the
    source reported it. Public like ``lobby_code``; never the token or the secret."""
    if row is None:
        return None
    return reads.CustomGameBotLobbyRead(
        party_code=row.party_code,
        created_at=row.created_at.isoformat(),
        expires_at=(row.created_at + PARTY_TTL).isoformat(),
        match_id=row.match_id,
    )


def _dump_lobby(
    lobby: Any,
    *,
    balance_result: bool,
    activity: tuple[int, Any] | None = None,
    live_started_at: Any = None,
    pregame: bool = False,
    live_seats: list[dict[str, Any]] | None = None,
    opener_index: int | None = None,
    draft: tuple[int, str, frozenset[int]] | None = None,
    members: dict[int, Any] | None = None,
    bot_lobby: Any = None,
) -> reads.CustomGameLobbyRead:
    """One lobby: its pager, its rolled map, its live match, when it was last balanced, its match count whenever the
    read counted them (the list and the detail read do) -- and, in the detail read, its own matchup and stage.

    ``balance_result`` is detail-only -- the solver document grows with every stored option and no list row renders
    it -- and so are ``state`` (``idle`` | ``ready`` | ``pregame`` | ``live``, spec §5, derived from that document and
    the live match; ``draft_setup`` / ``draft_live`` while the lobby's draft runs, and ``draft_session_id`` names it),
    ``live_started_at`` (the cards' elapsed clock: the match's start, or a live draft's first pick clock),
    ``live_seats``, ``live_ban_preset`` (the preset the live match started on, so a Live room still shows its settled
    bans) and ``opener_index``.
    ``lineup_recorded`` is false while a balanced lineup has not been played: the UI asks for confirmation before
    anything that would overwrite it.
    """
    out = reads.CustomGameLobbyRead(
        lobby_index=lobby.lobby_index,
        selected_variant_index=lobby.selected_variant_index,
        next_map_id=lobby.next_map_id,
        lobby_code=lobby.lobby_code,
        balanced_at=_iso(lobby.balanced_at),
        # Carried by the list read too: the page greys out a voice another
        # lobby of the same mix already took.
        team1_voice_channel_id=snowflake(lobby.team1_voice_channel_id),
        team2_voice_channel_id=snowflake(lobby.team2_voice_channel_id),
        # The match on the floor: started, not yet recorded or cancelled.
        live_encounter_id=lobby.live_encounter_id,
        # The bot's party for the CURRENT live match only; a party of a finished match is no longer shown.
        bot_lobby=_dump_bot_lobby(bot_lobby),
    )
    if activity is None:
        return out
    row = reads.CustomGameLobbyRowRead(**dict(out), matches_count=activity[0])
    if not balance_result:
        return row
    last_match_at = activity[1]
    return reads.CustomGameLobbyDetailRead(
        **dict(row),
        # Crowned on a copy: a lineup stored before captains existed reads back captained, and a read never
        # writes into the ORM's JSON.
        balance_result=_with_displays(
            with_captains(copy.deepcopy(as_lobby_document(lobby.balance_result_json))), members or {}
        ),
        lineup_recorded=lobby.balanced_at is None or (last_match_at is not None and last_match_at >= lobby.balanced_at),
        state=lobby_state(
            lobby.balance_result_json,
            lobby.selected_variant_index,
            lobby.live_encounter_id,
            pregame,
            draft[1] if draft is not None else None,
        ),
        draft_session_id=draft[0] if draft is not None else None,
        live_started_at=_iso(live_started_at),
        # The live match's seats as its ban room names them, and who bans first in the next one (spec §8.3).
        live_seats=[reads.CustomGameLiveSeatRead(**seat) for seat in live_seats or []],
        opener_index=opener_index,
        live_ban_preset=lobby.live_ban_preset,
    )


async def _discord_posts(
    session: Any, game: Any, discord_guild_id: str | None
) -> list[reads.CustomGameDiscordPostRead]:
    """Every Discord message this mix still has out there, oldest first.

    One read of ``discord_message`` by subject. ``deleted`` rows are left out --
    the message is gone and the row only survives as the bot's receipt -- while
    a ``deleting`` one stays visible until the bot confirms, so the button the
    host just pressed does not make the post flicker out and back.

    ``status`` is the effective one: a ``pending`` older than the command
    queue's TTL reads ``lost``, because nothing is going to post it now. The
    jump link needs the workspace's verified guild, so without one a posted
    message is still a post -- just not an addressable one.
    """
    rows = await discord_messages.repository.for_subject(
        session, mix_subject(game.id), statuses=("pending", "posted", "failed", "deleting")
    )
    return [
        reads.CustomGameDiscordPostRead(
            id=row.id,
            slot=row.slot,
            kind=row.kind,
            status=discord_messages.effective_status(row),
            url=discord_messages.jump_url(row, guild_id=discord_guild_id),
            error=row.error,
            created_at=_iso(row.created_at),
        )
        for row in rows
    ]


def _dump_game(
    game: Any,
    settings: reads.CustomGameSettingsRead,
    *,
    detail: bool = False,
    members: dict[int, Any] | None = None,
    host_display_name: str | None = None,
    roster_shape: RosterShapeRead | None = None,
    co_hosts: list[reads.CustomGameCoHostRead] | None = None,
    activity: tuple[int, Any] | None = None,
    lobbies: list[Any] | None = None,
    lobby_activity: dict[int, tuple[int, Any]] | None = None,
    discord_posts: list[reads.CustomGameDiscordPostRead] | None = None,
    live_started_at: dict[int, Any] | None = None,
    pregame_ids: frozenset[int] = frozenset(),
    live_seats: dict[int, list[dict[str, Any]]] | None = None,
    openers: dict[int, int | None] | None = None,
    draft_lobbies: dict[int, tuple[int, str, frozenset[int]]] | None = None,
    draft_started_at: dict[int, Any] | None = None,
    bot_lobbies: dict[int, Any] | None = None,
    bot_lobby_region: str | None = None,
    evening: reads.CustomGameEveningRead | None = None,
) -> reads.CustomGameRead:
    matches_count, last_match_at = activity if activity is not None else (0, None)
    return reads.CustomGameRead(
        id=game.id,
        workspace_id=game.workspace_id,
        # The mix's owner game: the board reads its roles, ranks and grid from this code, never from the browsing game.
        discipline=game.discipline,
        host_user_id=game.host_user_id,
        host_display_name=host_display_name,
        # Resolved (user_id + display_name) rather than raw ids, so the access
        # dialog never has to guess a name from a separate roster query.
        co_hosts=co_hosts or [],
        name=game.name,
        status=game.status,
        # When the host plans to begin, null when no time is set. Its reminder is the server's own business.
        starts_at=_iso(game.starts_at),
        settings=settings,
        # How many lobbies this mix runs, and what each of them is showing: the
        # matchup, the pager and the rolled map are per-lobby facts.
        lobby_count=game.lobby_count,
        lobbies=[
            _dump_lobby(
                lobby,
                balance_result=detail,
                # A read that counted no lobby (``lobby_activity`` absent) says nothing, rather than a false 0.
                activity=None if lobby_activity is None else lobby_activity.get(lobby.lobby_index, (0, None)),
                live_started_at=(live_started_at or {}).get(lobby.live_encounter_id)
                or (draft_started_at or {}).get(lobby.lobby_index),
                pregame=lobby.live_encounter_id in pregame_ids,
                live_seats=(live_seats or {}).get(lobby.live_encounter_id),
                opener_index=(openers or {}).get(lobby.lobby_index),
                draft=(draft_lobbies or {}).get(lobby.lobby_index),
                members=members,
                bot_lobby=(bot_lobbies or {}).get(lobby.live_encounter_id),
            )
            for lobby in (lobbies or [])
        ],
        # The viewer's remembered bot-lobby region of this game (null for anyone who has none, and anonymously).
        bot_lobby_region=bot_lobby_region,
        # Whether players may seat themselves here (closed | pool | benched) and
        # whether a seated one may re-order their own roles. Both are read by the
        # board's host controls and by the player's own panel.
        self_signup=game.self_signup,
        self_role_edit=game.self_role_edit,
        # The hero ban preset Start opens a room on; null = no bans (spec §4.3).
        hero_ban_preset=game.hero_ban_preset,
        # Fearless (spec §11.4): a player never picks a hero they played earlier in this mix.
        hero_fearless=game.hero_fearless,
        # The room's clock per ban / per pick in seconds; null = the preset's own.
        hero_ban_seconds=game.hero_ban_seconds,
        hero_pick_seconds=game.hero_pick_seconds,
        # Who a turn-by-turn pick is for (any teammate still without a hero), and whether only captains pick.
        hero_free_order=game.hero_free_order,
        hero_captains_only=game.hero_captains_only,
        # How a lobby forms its teams by default, and the draft's pick clock (spec §4.3).
        team_formation=game.team_formation,
        draft_pick_seconds=game.draft_pick_seconds,
        # Where "return everyone" sends them: the mix's own general voice.
        general_voice_channel_id=snowflake(game.general_voice_channel_id),
        # Every Discord message this mix has out there -- the signup card and
        # every lineup -- oldest first. Only the single-mix read pays for the
        # query; a list row carries the empty list rather than a missing key,
        # so one client type covers both reads.
        discord_posts=discord_posts or [],
        # How busy this mix has been, so the list can say "3 matches, 20m ago"
        # without fetching every mix's history.
        matches_count=matches_count,
        last_match_at=_iso(last_match_at),
        created_at=_iso(game.created_at),
        roster_shape=roster_shape,
        # Who won a finished mix, with its totals (``CustomGameService.evening``). The single-mix read's; null in a list
        # row, while the mix runs and when nothing was recorded.
        evening=evening,
    )


async def _game_settings(session: Any, game: Any, workspace_channel_id: int | None) -> reads.CustomGameSettingsRead:
    """One mix's settings. The list builds the same model from grouped reads
    (``_list``); this is the single-mix path."""
    return _dump_settings(
        await custom_game_service.team_names.mapping_for_game(session, game.id),
        await custom_game_service.host_config(session, game.host_user_id),
        game.discipline,
        workspace_channel_id,
    )


async def _with_roster(session: Any, game: Any, viewer_id: int | None = None) -> reads.CustomGameDetailRead:
    """Roster rows carry the member's name, role order, effective ranks and their source.

    Without the name a client only has member ids and has to guess from a
    separately paginated roster query. Without the source and the host's own
    layer, "2600" could equally be this host's number, the workspace canon or
    the game's native ladder, and the sheet could not say which it is about to
    overwrite.
    """
    # One read for both halves of the workspace's Discord binding: the channel
    # the settings carry, and the guild the posts' jump links need.
    channel_id, guild_id = await custom_game_service.discord_target(session, game.workspace_id, game.discipline)
    discord_posts = await _discord_posts(session, game, guild_id)
    settings = await _game_settings(session, game, channel_id)
    roster_shape = await custom_game_service.roster_shape(session, game)
    roster = list(await custom_game_service.roster.list_for_game(session, game.id))
    # One name lookup for every identity on the write side: the host and each
    # co-host are all ``auth.user.id``s, and the lookup is left-joined, so an
    # account that holds a role here without playing still resolves to a name.
    co_host_user_ids = await custom_game_service.co_hosts.user_ids_for_game(session, game.id)
    host_names = await custom_game_service.hosts(session, game.workspace_id, [game.host_user_id, *co_host_user_ids])
    host_display_name = host_names.get(game.host_user_id)
    co_hosts = [
        reads.CustomGameCoHostRead(user_id=user_id, display_name=host_names.get(user_id))
        for user_id in co_host_user_ids
    ]
    activity = (await custom_game_service.mix_rounds.activity_for_games(session, [game.id])).get(game.id)
    lobbies = list(await custom_game_service.lobbies.list_for_game(session, game.id))
    live_ids = [lobby.live_encounter_id for lobby in lobbies if lobby.live_encounter_id is not None]
    live_started_at = await custom_game_service.lobbies.live_started_at(session, live_ids) if live_ids else {}
    pregame_ids = await custom_game_service.lobbies.pregame_ids(session, live_ids)
    live_seats = await custom_game_service.lobbies.live_seats(session, live_ids)
    openers = {
        lobby.lobby_index: await custom_game_service.ban_opener(session, game, lobby)
        for lobby in lobbies
        if lobby.live_encounter_id is None
    }
    lobby_activity = await custom_game_service.mix_rounds.activity_for_lobbies(session, game.id)
    draft_lobbies = await custom_game_service.draft_lobbies(session, game.id)
    # A live draft is timed from its first pick's clock, as a match from its start (U1); a draft in setup has none.
    draft_starts = (
        await custom_game_service.drafts.first_clock_starts(session, [entry[0] for entry in draft_lobbies.values()])
        if draft_lobbies
        else {}
    )
    draft_started_at = {
        index: draft_starts[entry[0]] for index, entry in draft_lobbies.items() if entry[0] in draft_starts
    }
    bot_lobbies = await bot_lobby_service.bot_lobbies.for_encounters(session, live_ids)
    bot_lobby_region = await bot_lobby_service.region_for(session, viewer_id, game.discipline)
    evening = await custom_game_service.evening(session, game)
    # Derived once, here: the board, the player sheet and the bot all ask the
    # same question, and none of them should re-parse a solver document.
    current_lobby = current_lobbies(lobbies, draft_lobbies)
    members: dict[int, Any] = {}
    players: list[reads.CustomGamePlayerRead] = []
    if roster:
        member_ids = [row.workspace_member_id for row in roster]
        members = await custom_game_service.members(session, game.workspace_id, member_ids, discipline=game.discipline)
        roles_by_player = await custom_game_service.player_roles.roles_for_players(session, [row.id for row in roster])
        layer_rows = await custom_game_service.ranks.list_layer_rows(
            session,
            workspace_id=game.workspace_id,
            discipline=game.discipline,
            member_ids=member_ids,
            author_user_id=game.host_user_id,
        )
        resolved = await custom_game_service.ranks.resolve(
            session,
            workspace_id=game.workspace_id,
            discipline=game.discipline,
            members={member_id: member.player_id for member_id, member in members.items()},
            roles=list(rated_role_codes(game.discipline)),
            order=MIX_ORDER,
            author_user_id=game.host_user_id,
            grid=await custom_game_service.grid(session, game),
            layers=layer_rows,
        )
        author_ranks = (
            {}
            if game.host_user_id is None
            else {
                (row.workspace_member_id, row.role): row.rank_value
                for row in layer_rows
                if row.author_user_id is not None
            }
        )
        players = [
            _dump_row(
                row,
                members.get(row.workspace_member_id),
                roles_by_player.get(row.id, []) if row.role_selection_mode == MixRoleSelectionMode.EXPLICIT else None,
                resolved,
                author_ranks,
                current_lobby.get(row.workspace_member_id),
                discipline=game.discipline,
            )
            for row in roster
        ]
    mix = _dump_game(
        game,
        settings,
        detail=True,
        members=members,
        host_display_name=host_display_name,
        roster_shape=roster_shape,
        co_hosts=co_hosts,
        activity=activity,
        lobbies=lobbies,
        lobby_activity=lobby_activity,
        discord_posts=discord_posts,
        live_started_at=live_started_at,
        pregame_ids=pregame_ids,
        live_seats=live_seats,
        openers=openers,
        draft_lobbies=draft_lobbies,
        draft_started_at=draft_started_at,
        bot_lobbies=bot_lobbies,
        bot_lobby_region=bot_lobby_region,
        evening=reads.CustomGameEveningRead.model_validate(evening) if evening is not None else None,
    )
    return reads.CustomGameDetailRead(**dict(mix), players=players)


def _dump_round(
    round_: Any,
    map_info: dict[int, tuple[str, str | None]],
    bans: list[reads.CustomGameBanRead],
    picks: list[reads.CustomGamePickRead],
    log: tuple[int | None, str | None, str | None, str | None, datetime | None],
    by_ranker: bool,
) -> reads.CustomGameMatchRead:
    """One recorded round as the history wire spells it: the two seats by slot, the winning slot, the hero bans and
    whose hero each pick was."""
    stats_match_id, log_state, match_search, match_search_error, match_search_next_attempt_at = log
    encounter = round_.encounter
    teams = sorted(encounter.teams, key=lambda team: team.slot)
    map_id = encounter.games[0].map_id if encounter.games else None
    map_name, map_image_path = map_info.get(map_id, (None, None)) if map_id is not None else (None, None)
    return reads.CustomGameMatchRead(
        # The round's encounter id: also what undo takes.
        id=encounter.id,
        # Which lobby played it: the history chips and the per-lobby undo both
        # read this.
        lobby_index=round_.lobby_index,
        teams=[reads.CustomGameMatchTeamRead(slot=team.slot, name=team.name, score=int(team.score)) for team in teams],
        winner_slot=winner_slot(1, teams[0].score, teams[1].score),
        # The hero bans, in the order they were made (spec §8.4).
        bans=bans,
        # Each member's hero, in pick order (spec §11.6 R4-11).
        picks=picks,
        map_id=map_id,
        map_name=map_name,
        map_image_path=map_image_path,
        # What undoing this round gives back, frozen at record time -- the
        # mix's current points_per_win may say something else entirely.
        points_per_win_applied=round_.points_per_win_applied,
        # What moved ranks here, null when nothing did. The ranker's amounts differ per seat and are each player's
        # own (``last_rank_change`` of their seat read), so this public read only says that it did.
        rank_change=(
            MixRatingMode.POINTS if round_.points_per_win_applied else MixRatingMode.RANKER if by_ranker else None
        ),
        # The journal's actor: a ``players.user`` id.
        recorded_by=encounter.result_audit[0].actor_user_id if encounter.result_audit else None,
        # Confirmed, not created: a round's encounter is created when its match starts (Decision 7).
        recorded_at=_iso(encounter.confirmed_at),
        # Its statistics: the bound stats match, else (while there is none) whether the newest uploaded log or match
        # import is still coming or could not be bound, and whether the match is still being looked up by its players.
        stats_match_id=stats_match_id,
        log_state=log_state,
        match_search=match_search,
        # While searching, why it is still waiting (``no_match_yet`` | ``source_unavailable``); once it gave up, why:
        # ``no_linked_accounts``, ``not_found_in_window``, ``ambiguous: <ids>`` or the source's own refusal.
        match_search_error=match_search_error,
        # When a search still looking tries next; null otherwise.
        match_search_next_attempt_at=_iso(match_search_next_attempt_at),
    )


async def _dump_rounds(session: Any, rounds: list[Any]) -> list[reads.CustomGameMatchRead]:
    """Dump match history, resolving every round's map name and thumbnail, its hero bans and picks and its match log
    in one read each."""
    encounter_ids = [round_.encounter.id for round_ in rounds]
    map_ids = {round_.encounter.games[0].map_id for round_ in rounds if round_.encounter.games} - {None}
    map_info = await custom_game_service.round_map_info(session, map_ids)
    bans = await custom_game_service.mix_rounds.hero_bans(session, encounter_ids)
    picks = await custom_game_service.mix_rounds.hero_picks(session, encounter_ids)
    logs = await custom_game_service.mix_rounds.match_logs(session, encounter_ids)
    by_ranker = await custom_game_service.mix_rounds.ranker_moved(session, encounter_ids)
    return [
        _dump_round(
            round_,
            map_info,
            [reads.CustomGameBanRead(**ban) for ban in bans.get(round_.encounter.id, [])],
            [reads.CustomGamePickRead(**pick) for pick in picks.get(round_.encounter.id, [])],
            logs.get(round_.encounter.id, (None, None, None, None, None)),
            round_.encounter.id in by_ranker,
        )
        for round_ in rounds
    ]


def _dump_rotation(recommendations: list[Any]) -> list[reads.CustomGameRotationRead]:
    return [
        reads.CustomGameRotationRead(
            workspace_member_id=rec.member_id,
            status=rec.status,
            reason=rec.reason,
            consecutive_sat=rec.consecutive_sat,
            consecutive_played=rec.consecutive_played,
            games_played=rec.games_played,
        )
        for rec in recommendations
    ]


def _since(data: dict[str, Any]) -> datetime | None:
    """``?since=`` as a datetime -- the stats window, absent meaning all time.

    A query value arrives as a string (the gateway forwards them verbatim), so
    this is the one place it becomes a datetime. A trailing ``Z`` is accepted
    because that is what ``Date.toISOString()`` produces on the client side;
    anything ``fromisoformat`` cannot read is the caller's mistake, not an
    empty window.
    """
    raw = c.q1(data, "since")
    if raw is None or not str(raw).strip():
        return None
    try:
        return datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="since must be an ISO 8601 datetime"
        ) from None


async def _commit_match_deletion(session: Any) -> None:
    """Commit a write that deletes a mix's matches. An achievement granted or revoked on one goes with it by cascade,
    and nothing else tells the cached rarity."""
    await session.commit()
    await invalidate_after_commit(ACHIEVEMENTS)


def register(broker: Any, logger: Any) -> None:
    @broker.subscriber("rpc.balancer.custom.create")
    async def _create(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "create")
            body = _body(schemas.CustomGameCreate, data)
            game = await custom_game_service.create(
                session,
                workspace_id=workspace_id,
                host_user_id=_opt_int(data, "host_user_id") or user.id,
                name=body.name,
                actor_user_id=user.id,
                # An empty list opens an empty mix; the host fills it from the
                # roster sheet afterwards. There is no pool to default to.
                member_ids=body.member_ids,
                clone_from_game_id=body.clone_from_game_id,
                discipline=body.discipline,
                team_format_preset=body.team_format_preset,
                starts_at=body.starts_at,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="create", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.create", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.list")
    async def _list(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            workspace_id = _int(data, "workspace_id")
            query = build_query_model(schemas.CustomGameListQuery, data.get("query"))
            if not await workspace_viewable(session, optional_actor(data), workspace_id):
                return reads.CustomGamePageRead(items=[], next_before_id=None)
            rows, next_before_id = await custom_game_service.list(
                session,
                workspace_id=workspace_id,
                discipline=query.discipline,
                status=query.status,
                search=query.q or None,
                before_id=query.before_id,
                limit=query.limit,
            )
            game_ids = [row.id for row in rows]
            host_names = await custom_game_service.hosts(session, workspace_id, [row.host_user_id for row in rows])
            # One grouped read per per-row column family (activity, per-lobby
            # counts, seated players, maps, roster size, team names, points
            # knob) instead of a query per mix.
            activity = await custom_game_service.mix_rounds.activity_for_games(session, game_ids)
            lobby_activity = await custom_game_service.mix_rounds.lobby_activity_for_games(session, game_ids)
            players = await custom_game_service.mix_rounds.player_counts_for_games(session, game_ids)
            maps = await custom_game_service.mix_rounds.maps_for_games(session, game_ids)
            roster_counts = await custom_game_service.roster.counts_for_games(session, game_ids)
            team_names = await custom_game_service.team_names.mapping_for_games(session, game_ids)
            lobbies_by_game = await custom_game_service.lobbies.list_for_games(session, game_ids)
            # One query for the workspace's channels, for every row: the setting
            # is workspace-wide, so the list pays nothing per mix for carrying
            # it. No guild here -- a list row shows no Discord posts.
            config = await custom_game_service.workspace_configs.get_by_workspace(session, workspace_id)
            # A workspace's mixes are typically run by a handful of people, so one
            # grouped read beats a per-row lookup of the same few account rows.
            host_configs = await custom_game_service.host_prefs.by_users(session, [row.host_user_id for row in rows])
            items = [
                reads.CustomGameRowRead(
                    **dict(
                        _dump_game(
                            row,
                            _dump_settings(
                                team_names.get(row.id, {}),
                                host_configs.get(row.host_user_id),
                                row.discipline,
                                mix_channel_id(config.config_json if config is not None else None, row.discipline),
                            ),
                            host_display_name=host_names.get(row.host_user_id),
                            lobbies=lobbies_by_game.get(row.id, []),
                            activity=activity.get(row.id),
                            lobby_activity=lobby_activity.get(row.id, {}),
                        )
                    ),
                    players_count=players.get(row.id, 0),
                    roster_count=roster_counts.get(row.id, 0),
                    # A row shows a few thumbnails and says how many more there are.
                    maps=[
                        reads.CustomGameMapRead(name=name, image_path=image_path)
                        for name, image_path in maps.get(row.id, [])[:_LIST_MAPS]
                    ],
                    maps_count=len(maps.get(row.id, [])),
                )
                for row in rows
            ]
            return reads.CustomGamePageRead(items=items, next_before_id=next_before_id)

        return await c.envelope(logger, "custom.list", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.get")
    async def _get(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            workspace_id = _opt_int(data, "workspace_id")
            game = await custom_game_service.get(session, workspace_id=workspace_id, custom_game_id=_game_id(data))
            # AuthOptional: the viewer opens a hidden community's mix to its members, and carries their own remembered
            # bot-lobby region.
            viewer = optional_actor(data)
            await _gate_community(session, viewer, game.workspace_id)
            return await _with_roster(session, game, viewer.id if viewer is not None else None)

        return await c.envelope(logger, "custom.get", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.update_roster")
    async def _update_roster(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameRosterUpdate, data)
            game = await custom_game_service.update_roster(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                member_ids=body.member_ids,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="roster", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.update_roster", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.update_player")
    async def _update_player(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGamePlayerPatch, data)
            game = await custom_game_service.update_player(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                workspace_member_id=_int(data, "workspace_member_id"),
                patch=body.model_dump(exclude_unset=True),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
                # An away flag that flips reaches the lobby's running draft (spec §9.5).
                on_away=mix_draft_service.on_away,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="roster", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.update_player", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_participation")
    async def _set_participation(data: dict, msg: RabbitMessage) -> dict:
        """Move several roster rows between lineup states in ONE transaction.

        The rotation-hint button applies a whole verdict at once. N single-row
        patches would race on whose response lands last and need a follow-up
        refetch to converge; one request settles the whole lineup and emits one
        realtime signal.
        """

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGamePlayersParticipationPatch, data)
            game = await custom_game_service.set_participation(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                participation={player.workspace_member_id: player.participation for player in body.players},
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            # The card lists the bench apart, so the projector re-renders it.
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="roster", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_participation", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.self_get")
    async def _self_get(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            state = await custom_game_service.self_state(
                session,
                custom_game_id=_game_id(data),
                auth_user=user,
                workspace_id=await _self_workspace(session, data, user),
            )
            return reads.CustomGameSelfRead.model_validate(state)

        return await c.envelope(logger, "custom.self_get", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.self_current")
    async def _self_current(data: dict, msg: RabbitMessage) -> dict:
        """The caller's seat in the open mix they mean.

        What ``/mix seat`` in Discord asks when the player names no mix: the
        open one they are on the roster of answers for them, else the newest.
        ``not_found`` when there is none.
        """

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            state = await custom_game_service.self_current(
                session, workspace_id=_int(data, "workspace_id"), auth_user=user
            )
            return reads.CustomGameSelfRead.model_validate(state)

        return await c.envelope(logger, "custom.self_current", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.open_active")
    async def _open_active(data: dict, msg: RabbitMessage) -> dict:
        """Every open mix of the workspace -- ``/mix seat``'s autocomplete, and nothing else.

        No route, like ``hosted_active``. Any account may ask, as it may ask for
        its seat (``self_current``): joining is what makes a player a member.
        """

        async def op(session: Any) -> Any:
            c.active_actor(data)
            mixes = await custom_game_service.open_active(session, workspace_id=_int(data, "workspace_id"))
            return [reads.CustomGameOpenRead.model_validate(mix) for mix in mixes]

        return await c.envelope(logger, "custom.open_active", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.hosted_active")
    async def _hosted_active(data: dict, msg: RabbitMessage) -> dict:
        """The open mixes the caller may run -- ``/mix move``'s autocomplete, and nothing else.

        No route: the bot is the only caller, and the site's own mix list
        (``custom.list``) already answers this for a page.
        """

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            mixes = await custom_game_service.hosted_active(
                session, workspace_id=_int(data, "workspace_id"), auth_user=user
            )
            return [reads.CustomGameOpenRead.model_validate(mix) for mix in mixes]

        return await c.envelope(logger, "custom.hosted_active", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.self_join")
    async def _self_join(data: dict, msg: RabbitMessage) -> dict:
        """Seat the caller. Not gated by ``_require_mix``: somebody joining a
        workspace's mix for the first time is not a member of it yet -- the
        enrolment is part of what this does."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            custom_game_id = _game_id(data)
            state = await custom_game_service.self_join(
                session,
                custom_game_id=custom_game_id,
                auth_user=user,
                workspace_id=await _self_workspace(session, data, user),
            )
            await session.commit()
            return reads.CustomGameSelfRead.model_validate(state)

        return await c.envelope(logger, "custom.self_join", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.self_leave")
    async def _self_leave(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            custom_game_id = _game_id(data)
            state = await custom_game_service.self_leave(
                session,
                custom_game_id=custom_game_id,
                auth_user=user,
                workspace_id=await _self_workspace(session, data, user),
            )
            await session.commit()
            return reads.CustomGameSelfRead.model_validate(state)

        return await c.envelope(logger, "custom.self_leave", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.self_update")
    async def _self_update(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            body = _body(schemas.CustomGameSelfUpdate, data)
            custom_game_id = _game_id(data)
            state = await custom_game_service.self_update(
                session,
                custom_game_id=custom_game_id,
                auth_user=user,
                # exclude_unset keeps "don't touch my roles" apart from
                # "roles: null" (= every ranked role).
                patch=body.model_dump(exclude_unset=True),
                workspace_id=await _self_workspace(session, data, user),
            )
            await session.commit()
            return reads.CustomGameSelfRead.model_validate(state)

        return await c.envelope(logger, "custom.self_update", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.self_away")
    async def _self_away(data: dict, msg: RabbitMessage) -> dict:
        """Step away from the mix and back: the caller's own row, gated like a role edit minus the host's switch."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            body = _body(schemas.CustomGameSelfAway, data)
            state = await custom_game_service.self_set_away(
                session,
                custom_game_id=_game_id(data),
                auth_user=user,
                away=body.away,
                workspace_id=await _self_workspace(session, data, user),
                # An away flag that flips reaches the lobby's running draft (spec §9.5).
                on_away=mix_draft_service.on_away,
            )
            await session.commit()
            return reads.CustomGameSelfRead.model_validate(state)

        return await c.envelope(logger, "custom.self_away", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_self_service")
    async def _set_self_service(data: dict, msg: RabbitMessage) -> dict:
        """The host's switches, so this one IS an ordinary mix write: membership
        plus host-or-co-host in ``_writable``."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameSelfServicePatch, data)
            game = await custom_game_service.set_self_service(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                patch=body.model_dump(exclude_unset=True),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="member", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_self_service", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_ban_preset")
    async def _set_ban_preset(data: dict, msg: RabbitMessage) -> dict:
        """The mix's hero ban preset, Fearless and clocks: an ordinary mix write, membership plus host-or-co-host in
        ``_writable``."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameBanPresetPatch, data)
            game = await custom_game_service.set_ban_preset(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                hero_ban_preset=body.hero_ban_preset,
                hero_fearless=body.hero_fearless,
                # exclude_unset keeps "leave the clock alone" apart from "null" (= the preset's own clock).
                clocks=body.model_dump(include={"hero_ban_seconds", "hero_pick_seconds"}, exclude_unset=True),
                hero_free_order=body.hero_free_order,
                hero_captains_only=body.hero_captains_only,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="member", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_ban_preset", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_draft_settings")
    async def _set_draft_settings(data: dict, msg: RabbitMessage) -> dict:
        """The mix's team formation and pick clock: an ordinary mix write, host-or-co-host in ``_writable``."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameDraftSettingsPatch, data)
            game = await custom_game_service.set_draft_settings(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                team_formation=body.team_formation,
                draft_pick_seconds=body.draft_pick_seconds,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="member", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_draft_settings", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.draft_seed")
    async def _draft_seed(data: dict, msg: RabbitMessage) -> dict:
        """Draft: the lobby re-formed as a captain draft over its seated set (spec §9.2)."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameDraftSeed, data)
            game = await mix_draft_service.seed_lobby(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="draft", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.draft_seed", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.draft_split")
    async def _draft_split(data: dict, msg: RabbitMessage) -> dict:
        """Split pool: one draft per lobby over the seated set split by strength (spec §9.2)."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            game = await mix_draft_service.split_pool(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="draft", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.draft_split", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.draft_captain")
    async def _draft_captain(data: dict, msg: RabbitMessage) -> dict:
        """Replace a draft team's captain (spec §9.3, §9.5)."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameDraftCaptainPatch, data)
            game = await mix_draft_service.replace_captain(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                team_id=body.team_id,
                player_id=body.player_id,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="draft", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.draft_captain", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.draft_add_player")
    async def _draft_add_player(data: dict, msg: RabbitMessage) -> dict:
        """A waiting player joins a lobby's draft short of a role (spec §9.5)."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameDraftPlayerAdd, data)
            game = await mix_draft_service.add_player(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                workspace_member_id=body.workspace_member_id,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="draft", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.draft_add_player", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_lobby_count")
    async def _set_lobby_count(data: dict, msg: RabbitMessage) -> dict:
        """How many lobbies this mix runs (1..6). Shrinking drops the lobbies past
        the new count and the pins that named them -- see ``CustomGameService.set_lobby_count``."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameLobbyCountPatch, data)
            game = await custom_game_service.set_lobby_count(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_count=body.lobby_count,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="lobby", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_lobby_count", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.rename")
    async def _rename(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameRename, data)
            game = await custom_game_service.rename(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                name=body.name,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            # The signup card shows the name, so it re-renders like any other change.
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="name", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.rename", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_start")
    async def _set_start(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameStartPatch, data)
            game = await custom_game_service.set_start(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                starts_at=body.starts_at,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            # The signup card shows the start, so it re-renders like any other change.
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="start", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_start", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.balance")
    async def _balance(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameBalanceRequest, data)
            game = await custom_game_service.balance(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                scope=body.scope,
                lobby_index=body.lobby_index,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            # A one-lobby balance benches the overflow, which the card shows.
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="balance", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.balance", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_team_names")
    async def _set_team_names(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameTeamNamesPatch, data)
            game = await custom_game_service.set_team_names(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                team_names=body.team_names,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="team_names", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_team_names", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_points_per_win")
    async def _set_points_per_win(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGamePointsPatch, data)
            game = await custom_game_service.set_points_per_win(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                points=body.points_per_win,
                actor_user_id=user.id,
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_points_per_win", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_next_map")
    async def _set_next_map(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameNextMapPatch, data)
            game = await custom_game_service.set_next_map(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                map_id=body.map_id,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="next_map", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_next_map", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_lobby_code")
    async def _set_lobby_code(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameLobbyCodePatch, data)
            game = await custom_game_service.set_lobby_code(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                lobby_code=body.lobby_code,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="lobby_code", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_lobby_code", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.create_bot_lobby")
    async def _create_bot_lobby(data: dict, msg: RabbitMessage) -> dict:
        """Have the game's bot open the in-game lobby for the lobby's live match; the party's join code becomes the
        lobby's ``lobby_code`` and the region is remembered for this host."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameBotLobbyCreate, data)
            game = await bot_lobby_service.create(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                region=body.region,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="bot_lobby", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.create_bot_lobby", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.ingest_status")
    async def _ingest_status(data: dict, msg: RabbitMessage) -> dict:
        """Per roster row, whether the player's own client uploads their matches; account ids stay server-side."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            await _gate_community(session, user, workspace_id)
            game = await custom_game_service.get(session, workspace_id=workspace_id, custom_game_id=_game_id(data))
            return reads.CustomGameIngestStatusRead.model_validate(await bot_lobby_service.ingest_status(session, game))

        return await c.envelope(logger, "custom.ingest_status", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.bot_lobby_callback")
    async def _bot_lobby_callback(data: dict, msg: RabbitMessage) -> dict:
        """The game source reporting a party's match id (public route; the token in the path is the credential).
        Answers ok for every token so the endpoint is no oracle; the gateway relays the raw body and secret header."""

        async def op(session: Any) -> Any:
            await bot_lobby_service.accept_callback(
                session,
                token=str(data.get("token") or ""),
                body=str(data.get("body") or ""),
                secret=str(data.get("secret") or "") or None,
            )
            await session.commit()
            return {}

        return await c.envelope(logger, "custom.bot_lobby_callback", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_variant_index")
    async def _set_variant_index(data: dict, msg: RabbitMessage) -> dict:
        """Which balance option the mix shows. The pager is the host's, the
        view is everyone's -- see ``CustomGameService.set_variant_index``."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameVariantIndexPatch, data)
            game = await custom_game_service.set_variant_index(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                variant_index=body.variant_index,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="variant_index", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_variant_index", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.post_discord")
    async def _post_discord(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGamePostDiscord, data)
            channel_id, commands = await mix_discord_service.discord_lineup(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                variant_index=body.variant_index,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            # Nothing about the mix itself changed, but the post it is about to
            # make is a row of its own, so the commit is real and the board
            # hears about the new entry in ``discord_posts``.
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=_game_id(data), change="discord", actor_user_id=user.id
            )
            await discord_messages.enqueue(session, commands)
            await session.commit()
            return reads.CustomGameDiscordQueuedRead(status="queued", channel_id=str(channel_id))

        return await c.envelope(logger, "custom.post_discord", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_voice_channels")
    async def _set_voice_channels(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameVoicePatch, data)
            game = await mix_voice_service.set_voice_channels(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                general_voice_channel_id=_opt_snowflake(body.general_voice_channel_id),
                lobbies=[
                    (
                        lobby.lobby_index,
                        _opt_snowflake(lobby.team1_voice_channel_id),
                        _opt_snowflake(lobby.team2_voice_channel_id),
                    )
                    for lobby in body.lobbies
                ],
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="voice", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_voice_channels", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.voice_options")
    async def _voice_options(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            options = await mix_voice_service.voice_options(
                session,
                # A list out of the bot's cache: a silent bot is "unreachable" long before the gateway gives up.
                discord=DiscordClient(broker=broker),
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            return reads.CustomGameVoiceOptionsRead.model_validate(options)

        return await c.envelope(logger, "custom.voice_options", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.voice_move")
    async def _voice_move(data: dict, msg: RabbitMessage) -> dict:
        """Seated players into their team voices. The page, ``/mix move`` and the
        lineup card's button all land here; the report is the whole answer."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            custom_game_id = _game_id(data)
            workspace_id = await _voice_workspace_id(session, data, custom_game_id)
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameVoiceRun, data)
            report = await mix_voice_service.voice_move(
                session,
                discord=_voice_discord(broker),
                workspace_id=workspace_id,
                custom_game_id=custom_game_id,
                lobby_index=body.lobby_index,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            return reads.CustomGameVoiceReportRead.model_validate(report)

        return await c.envelope(logger, "custom.voice_move", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.voice_return")
    async def _voice_return(data: dict, msg: RabbitMessage) -> dict:
        """Everyone in the team voices back to the general voice."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            custom_game_id = _game_id(data)
            workspace_id = await _voice_workspace_id(session, data, custom_game_id)
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameVoiceRun, data)
            report = await mix_voice_service.voice_return(
                session,
                discord=_voice_discord(broker),
                workspace_id=workspace_id,
                custom_game_id=custom_game_id,
                lobby_index=body.lobby_index,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            return reads.CustomGameVoiceReportRead.model_validate(report)

        return await c.envelope(logger, "custom.voice_return", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.post_signup")
    async def _post_signup(data: dict, msg: RabbitMessage) -> dict:
        """Open signup and post the card that announces it, in one click."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGamePostSignup, data)
            channel_id, commands = await mix_discord_service.signup_post(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                self_signup=body.self_signup,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            # The signup mode is a fact about the mix, so the board refreshes;
            # delivery of the card itself is the bot's problem.
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=_game_id(data), change="member", actor_user_id=user.id
            )
            # Queued in THIS transaction: the outbox ties delivery to the
            # commit, so a failed write announces nothing. The previous card's
            # delete leads, so the channel never holds two cards counting two
            # different rosters.
            await discord_messages.enqueue(session, commands)
            await session.commit()
            return reads.CustomGameDiscordQueuedRead(status="queued", channel_id=str(channel_id))

        return await c.envelope(logger, "custom.post_signup", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.post_summary")
    async def _post_summary(data: dict, msg: RabbitMessage) -> dict:
        """Post a finished mix's summary to its channel, in place of the one already there."""

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            channel_id, commands = await mix_discord_service.summary_post(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=_game_id(data), change="discord", actor_user_id=user.id
            )
            await discord_messages.enqueue(session, commands)
            await session.commit()
            return reads.CustomGameDiscordQueuedRead(status="queued", channel_id=str(channel_id))

        return await c.envelope(logger, "custom.post_summary", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.delete_discord_post")
    async def _delete_discord_post(data: dict, msg: RabbitMessage) -> dict:
        """Take one of this mix's Discord messages down, by its ``discord_posts`` id.

        The host's own undo for a post they did not mean to make. Same grant as
        making one (host, co-host or superuser), and the refreshed mix comes
        back so the page re-renders the list it just changed.
        """

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            game, commands = await mix_discord_service.delete_discord_post(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                # Path parameter, not a body: the route is
                # DELETE .../discord/posts/{post_id}.
                post_id=_int(data, "post_id"),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="discord", actor_user_id=user.id
            )
            await discord_messages.enqueue(session, commands)
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.delete_discord_post", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.discord_view")
    async def _discord_view(data: dict, msg: RabbitMessage) -> dict:
        """What discord-service renders a mix's cards from.

        Internal, service-to-service only (no gateway route, no identity): the
        bot calls it for the ``mix.signup``/``mix.lineup``/``mix.summary`` rows it posts or
        re-renders, naming each lineup by the ``(lobby_index, match_number)`` of
        its slot. ``not_found`` for a mix that no longer exists.
        """

        async def op(session: Any) -> Any:
            body = schemas.CustomGameDiscordView.model_validate(data or {})
            view = await mix_discord_service.discord_view(
                session,
                body.custom_game_id,
                [(lineup.lobby_index, lineup.match_number) for lineup in body.lineups],
                board_url_base=config.public_site_url,
            )
            return reads.CustomGameDiscordViewRead.model_validate(view)

        return await c.envelope(logger, "custom.discord_view", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.transfer_host")
    async def _transfer_host(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameHostTransfer, data)
            game = await custom_game_service.transfer_host(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                new_host_user_id=body.new_host_user_id,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            # The card names the host, so handing the mix over re-renders it.
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="host", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.transfer_host", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.add_co_host")
    async def _add_co_host(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameCoHostPatch, data)
            game = await custom_game_service.add_co_host(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                co_host_user_id=body.co_host_user_id,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="co_hosts", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.add_co_host", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.remove_co_host")
    async def _remove_co_host(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            game = await custom_game_service.remove_co_host(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                # Path parameter, not a body: the route is
                # DELETE .../co-hosts/{co_host_user_id}.
                co_host_user_id=_int(data, "co_host_user_id"),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="co_hosts", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.remove_co_host", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.swap_seats")
    async def _swap_seats(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameSeatSwap, data)
            game = await custom_game_service.swap_seats(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                variant_index=body.variant_index,
                first_uuid=body.first_uuid,
                second_uuid=body.second_uuid,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="teams", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.swap_seats", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.set_captain")
    async def _set_captain(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameCaptainPatch, data)
            game = await custom_game_service.set_captain(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                workspace_member_id=body.workspace_member_id,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="teams", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.set_captain", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.start_match")
    async def _start_match(data: dict, msg: RabbitMessage) -> dict:
        """Start a lobby's match, then split its players into their team voices when it has both (Q24b).

        The split runs after the commit: a Discord hiccup must not undo a started match. The move only touches
        members already in a voice of the category, so the Voices button repeating it is harmless.
        """

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameMatchStart, data)
            game = await custom_game_service.start_match(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                flip_opener=body.flip_opener,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="match", actor_user_id=user.id
            )
            await session.commit()
            lobby = await custom_game_service.lobbies.get(session, game.id, body.lobby_index)
            if lobby.team1_voice_channel_id is not None and lobby.team2_voice_channel_id is not None:
                try:
                    await mix_voice_service.voice_move(
                        session,
                        discord=_voice_discord(broker),
                        workspace_id=workspace_id,
                        custom_game_id=game.id,
                        lobby_index=body.lobby_index,
                        actor_user_id=user.id,
                        actor_is_superuser=user.is_superuser,
                    )
                except HTTPException as exc:
                    logger.warning(f"custom.start_match: voice split skipped ({exc.detail})")
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.start_match", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.cancel_match")
    async def _cancel_match(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameMatchRun, data)
            game = await custom_game_service.cancel_match(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="match", actor_user_id=user.id
            )
            await _commit_match_deletion(session)
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.cancel_match", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.record_outcome")
    async def _record_outcome(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            body = _body(schemas.CustomGameRecordOutcome, data)
            game = await custom_game_service.record_outcome(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                lobby_index=body.lobby_index,
                winner=body.outcome.winner,
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="outcome", actor_user_id=user.id
            )
            await session.commit()
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.record_outcome", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.match_history")
    async def _match_history(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            workspace_id = _int(data, "workspace_id")
            await _gate_community(session, optional_actor(data), workspace_id)
            matches = await custom_game_service.list_matches(
                session, workspace_id=workspace_id, custom_game_id=_game_id(data)
            )
            return await _dump_rounds(session, matches)

        return await c.envelope(logger, "custom.match_history", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.undo_match")
    async def _undo_match(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            game = await custom_game_service.undo_last_match(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                match_id=_int(data, "match_id"),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="outcome", actor_user_id=user.id
            )
            await _commit_match_deletion(session)
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.undo_match", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.rotation")
    async def _rotation(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            workspace_id = _int(data, "workspace_id")
            await _gate_community(session, optional_actor(data), workspace_id)
            recommendations = await custom_game_service.rotation(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                # Query param: the rotation is a read, and which lobby it ranks
                # for is part of the question, not a body.
                lobby_index=c.q1(data, "lobby_index", int, 0),
            )
            return _dump_rotation(recommendations)

        return await c.envelope(logger, "custom.rotation", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.stats")
    async def _stats(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            workspace_id = _int(data, "workspace_id")
            since = _since(data)
            raw = c.q1(data, "discipline")
            # Absent or ``all`` is the workspace-wide scoreboard across every game; a code narrows to one.
            discipline = (
                None
                if raw in (None, "", "all")
                else await workspace_discipline(session, workspace_id=workspace_id, requested=raw)
            )
            scoreboard = (
                await custom_game_service.mix_stats(
                    session, workspace_id=workspace_id, discipline=discipline, since=since
                )
                if await workspace_viewable(session, optional_actor(data), workspace_id)
                else {"members": [], "mixes": 0, "matches": 0}
            )
            # The filter is echoed back normalized: the client renders the
            # window it actually got, not the string it happened to send.
            return reads.CustomGameStatsRead.model_validate({"since": _iso(since), **scoreboard})

        return await c.envelope(logger, "custom.stats", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.player_record")
    async def _player_record(data: dict, msg: RabbitMessage) -> dict:
        """The mix block of a player's profile. Public, except that a hidden community answers its own people only."""

        async def op(session: Any) -> Any:
            discipline = c.q1(data, "discipline")
            if discipline not in DISCIPLINES:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"discipline_not_installed: {discipline!r}"
                )
            workspace_id = q_workspace_id(data)
            if workspace_id is not None:
                await ensure_workspace_viewable(session, optional_actor(data), workspace_id)
            record = await custom_game_service.player_record(
                session, player_id=c.path_int(data, "player_id"), discipline=discipline, workspace_id=workspace_id
            )
            return reads.CustomGamePlayerRecordRead.model_validate(record)

        return await c.envelope(logger, "custom.player_record", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.close")
    async def _close(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "update")
            game = await custom_game_service.close(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="close", actor_user_id=user.id
            )
            await _commit_match_deletion(session)
            return await _with_roster(session, game, user.id)

        return await c.envelope(logger, "custom.close", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.delete")
    async def _delete(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            _require_mix(user, workspace_id, "delete")
            game = await custom_game_service.cancel(
                session,
                workspace_id=workspace_id,
                custom_game_id=_game_id(data),
                actor_user_id=user.id,
                actor_is_superuser=user.is_superuser,
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=game.id, change="delete", actor_user_id=user.id
            )
            await _commit_match_deletion(session)
            channel_id, guild_id = await custom_game_service.discord_target(session, workspace_id, game.discipline)
            return _dump_game(
                game,
                await _game_settings(session, game, channel_id),
                lobbies=(await custom_game_service.lobbies.list_for_games(session, [game.id])).get(game.id, []),
                activity=(await custom_game_service.mix_rounds.activity_for_games(session, [game.id])).get(game.id),
                discord_posts=await _discord_posts(session, game, guild_id),
            )

        return await c.envelope(logger, "custom.delete", op, session_factory=_SF)

    @broker.subscriber("rpc.balancer.custom.hard_delete")
    async def _hard_delete(data: dict, msg: RabbitMessage) -> dict:
        """Permanently deletes a mix. Workspace admin only -- unlike ``delete``
        (a status flip a host can trigger on their own game) this destroys the
        row and every match it recorded, so it needs more than host-or-co-host.

        Its Discord messages go with it: a card advertising a mix that no longer
        exists is worse than no card, so every live one is deleted from the
        channel once the deletion itself has committed.
        """

        async def op(session: Any) -> Any:
            user = c.active_actor(data)
            workspace_id = _int(data, "workspace_id")
            c.require_member(user, workspace_id)
            _require_workspace_admin(user, workspace_id)
            custom_game_id = _game_id(data)
            commands = await custom_game_service.hard_delete(
                session, workspace_id=workspace_id, custom_game_id=custom_game_id
            )
            await emit_pickup_mix_changed(
                session, workspace_id, custom_game_id=custom_game_id, change="hard_delete", actor_user_id=user.id
            )
            await discord_messages.enqueue(session, commands)
            await _commit_match_deletion(session)
            return reads.CustomGameDeletedRead(id=custom_game_id)

        return await c.envelope(logger, "custom.hard_delete", op, session_factory=_SF)
