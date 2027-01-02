"""OpenAPI request/response model map for balancer-service RPC subjects.

Schemas-only module consumed by the export script — see ``shared.rpc.openapi``.
Models mirror the handlers' direct model construction / serializer return types
(src/rpc/*.py + src/schemas). Nullable-on-empty reads (tournament_config_get,
balance_get) and bare-dict / 204 handlers are omitted.
"""

from __future__ import annotations

from shared.core.pagination import Paginated
from shared.rpc.openapi import Op, QueryParam
from shared.services.chat import (
    HISTORY_DEFAULT,
    HISTORY_MAX,
    ChatEnvelope,
    ChatMessageRead,
    ChatMuteInput,
    ChatMuteRead,
    ChatPostInput,
    ChatSettings,
    ChatSettingsInput,
)
from src import schemas
from src.schemas import custom_game
from src.schemas import custom_game_read as reads
from src.schemas.ranks import CURRENT_LAYERS, LAYERS, SORTS

OPERATIONS: dict[str, Op] = {
    # ── config (public) ────────────────────────────────────────────────────
    "rpc.balancer.config": Op(
        response=schemas.BalancerConfigResponse,
        query_params=(
            QueryParam(
                "discipline",
                description="Whose role weights the defaults and presets carry; absent: every role neutral. "
                "404 `discipline_not_installed` for an unknown code.",
            ),
        ),
    ),
    # ── admin: configs + balance ───────────────────────────────────────────
    "rpc.balancer.admin.tournament_config_upsert": Op(
        request=schemas.BalancerTournamentConfigUpsert, response=schemas.BalancerTournamentConfigRead
    ),
    "rpc.balancer.admin.balance_save": Op(request=schemas.BalanceSaveRequest, response=schemas.BalanceRead),
    "rpc.balancer.admin.balance_export": Op(response=schemas.BalanceExportResponse),
    "rpc.balancer.admin.balance_ranks_export": Op(response=schemas.RanksExportResponse),
    "rpc.balancer.admin.workspace_config_get": Op(response=schemas.WorkspaceBalancerConfigRead),
    "rpc.balancer.admin.workspace_config_upsert": Op(
        request=schemas.WorkspaceBalancerConfigUpsert, response=schemas.WorkspaceBalancerConfigRead
    ),
    "rpc.balancer.admin.workspace_ranker_get": Op(response=schemas.WorkspaceRankerRead),
    "rpc.balancer.admin.workspace_ranker_upsert": Op(
        request=schemas.WorkspaceRankerUpsert, response=schemas.WorkspaceRankerRead
    ),
    "rpc.balancer.admin.workspace_ranker_rebuild": Op(response=schemas.WorkspaceRankerRebuildRead),
    # ── jobs (public, Redis-backed) ────────────────────────────────────────
    "rpc.balancer.jobs.status": Op(response=schemas.JobStatusResponse),
    "rpc.balancer.jobs.result": Op(response=schemas.BalanceJobResult),
    "rpc.balancer.jobs.create": Op(
        response=schemas.CreateJobResponse,
        query_params=(
            QueryParam("workspace_id", "integer", required=True),
            QueryParam(
                "discipline",
                description="The game the upload is balanced for (enabled in the workspace); required without "
                "tournament_id, and must equal the tournament's game with one.",
            ),
        ),
    ),
    # No player payload: the xv-1 input is built server-side from the one roster
    # engine, so a tournament balance and its draft cannot read different ranks.
    "rpc.balancer.jobs.create_for_tournament": Op(
        request=schemas.TournamentBalanceRequest, response=schemas.CreateJobResponse
    ),
    # Synchronous, stateless twin: the pool and the roster shape ride in the
    # request, the teams come back in the response (same shape as jobs.result).
    "rpc.balancer.balance": Op(
        request=schemas.BalanceRequest,
        response=schemas.BalanceJobResult,
        query_params=(
            QueryParam("workspace_id", "integer", required=True),
            QueryParam("discipline", required=True, description="The installed game the pool is balanced for."),
        ),
    ),
    # ── draft: public reads ────────────────────────────────────────────────
    "rpc.balancer.draft.tournament_board": Op(response=schemas.DraftBoardSnapshot),
    "rpc.balancer.draft.session_get": Op(response=schemas.DraftSessionRead),
    "rpc.balancer.draft.session_board": Op(response=schemas.DraftBoardSnapshot),
    "rpc.balancer.draft.suggestions": Op(response=schemas.DraftSuggestionsResponse),
    "rpc.balancer.draft.feasibility": Op(response=schemas.DraftFeasibilityResponse),
    "rpc.balancer.draft.pick_options": Op(response=schemas.DraftPickOptionsResponse),
    "rpc.balancer.draft.player_role_edit": Op(
        request=schemas.DraftRoleEditRequest,
        response=schemas.DraftRoleEditResponse,
    ),
    "rpc.balancer.draft.team_fit": Op(response=schemas.DraftTeamFitResponse),
    "rpc.balancer.draft.queue_get": Op(response=schemas.DraftTeamQueueResponse),
    "rpc.balancer.draft.queue_set": Op(
        request=schemas.DraftTeamQueueRequest,
        response=schemas.DraftTeamQueueResponse,
    ),
    "rpc.balancer.draft.journal": Op(
        response=schemas.DraftJournalResponse,
        query_params=(
            QueryParam(
                "limit",
                "integer",
                description="Page size, clamped to 1..500, default 100.",
            ),
        ),
    ),
    # ── draft: room chat (shared chat service; same shapes in tournament) ──
    # chat_delete / chat_mute_clear answer a bare {"deleted": true}, so they are
    # documented in DOCS only — this module maps whole models.
    "rpc.balancer.draft.chat_history": Op(
        response=ChatEnvelope,
        query_params=(
            QueryParam("after_id", "integer", description="Only messages newer than this id (live tail)."),
            QueryParam(
                "limit", "integer", description=f"Page size, clamped to 1..{HISTORY_MAX}, default {HISTORY_DEFAULT}."
            ),
        ),
    ),
    "rpc.balancer.draft.chat_post": Op(request=ChatPostInput, response=ChatMessageRead),
    "rpc.balancer.draft.chat_settings": Op(request=ChatSettingsInput, response=ChatSettings),
    "rpc.balancer.draft.chat_mute_set": Op(request=ChatMuteInput, response=ChatMuteRead),
    # ── draft: admin lifecycle (all -> DraftSessionRead) ───────────────────
    "rpc.balancer.draft.session_list": Op(response=schemas.DraftSessionRead, response_array=True),
    "rpc.balancer.draft.session_create": Op(
        request=schemas.DraftSessionCreateRequest, response=schemas.DraftSessionRead
    ),
    "rpc.balancer.draft.seed": Op(request=schemas.DraftSeedRequest, response=schemas.DraftSeedResponse),
    "rpc.balancer.draft.session_patch": Op(request=schemas.DraftSessionPatchRequest, response=schemas.DraftSessionRead),
    "rpc.balancer.draft.start": Op(response=schemas.DraftSessionRead),
    "rpc.balancer.draft.pause": Op(response=schemas.DraftSessionRead),
    "rpc.balancer.draft.resume": Op(response=schemas.DraftSessionRead),
    "rpc.balancer.draft.cancel": Op(response=schemas.DraftSessionRead),
    "rpc.balancer.draft.rollback": Op(request=schemas.DraftRollbackRequest, response=schemas.DraftSessionRead),
    "rpc.balancer.draft.export": Op(response=schemas.DraftExportResponse),
    "rpc.balancer.draft.export_ranks": Op(response=schemas.RanksExportResponse),
    # ── draft: pick actions (all -> DraftSessionRead) ──────────────────────
    "rpc.balancer.draft.pick_select": Op(request=schemas.DraftPickSelectRequest, response=schemas.DraftSessionRead),
    "rpc.balancer.draft.pick_autopick": Op(request=schemas.DraftPickAutopickRequest, response=schemas.DraftSessionRead),
    "rpc.balancer.draft.pick_extend": Op(request=schemas.DraftPickExtendRequest, response=schemas.DraftSessionRead),
    "rpc.balancer.draft.pick_override": Op(request=schemas.DraftPickOverrideRequest, response=schemas.DraftSessionRead),
    # ── pickup mixes: canonical public entity read ────────────────────────
    "rpc.balancer.custom.get": Op(
        response=reads.CustomGameDetailRead,
        query_params=(
            QueryParam(
                "workspace_id", "integer", description="Optional community restriction; a foreign mix returns 404."
            ),
        ),
    ),
    "rpc.balancer.custom.list": Op(query=custom_game.CustomGameListQuery, response=reads.CustomGamePageRead),
    # ── pickup mixes: writes (nearly all -> the refreshed CustomGameDetailRead) ─
    "rpc.balancer.custom.create": Op(request=custom_game.CustomGameCreate, response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.update_roster": Op(
        request=custom_game.CustomGameRosterUpdate, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.update_player": Op(
        request=custom_game.CustomGamePlayerPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.self_update": Op(request=custom_game.CustomGameSelfUpdate, response=reads.CustomGameSelfRead),
    "rpc.balancer.custom.self_away": Op(request=custom_game.CustomGameSelfAway, response=reads.CustomGameSelfRead),
    "rpc.balancer.custom.set_self_service": Op(
        request=custom_game.CustomGameSelfServicePatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_ban_preset": Op(
        request=custom_game.CustomGameBanPresetPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_draft_settings": Op(
        request=custom_game.CustomGameDraftSettingsPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.draft_seed": Op(request=custom_game.CustomGameDraftSeed, response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.draft_captain": Op(
        request=custom_game.CustomGameDraftCaptainPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.draft_add_player": Op(
        request=custom_game.CustomGameDraftPlayerAdd, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_participation": Op(
        request=custom_game.CustomGamePlayersParticipationPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.balance": Op(
        request=custom_game.CustomGameBalanceRequest, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_lobby_count": Op(
        request=custom_game.CustomGameLobbyCountPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.rename": Op(request=custom_game.CustomGameRename, response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.set_start": Op(request=custom_game.CustomGameStartPatch, response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.set_team_names": Op(
        request=custom_game.CustomGameTeamNamesPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_points_per_win": Op(
        request=custom_game.CustomGamePointsPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_next_map": Op(
        request=custom_game.CustomGameNextMapPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_lobby_code": Op(
        request=custom_game.CustomGameLobbyCodePatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.create_bot_lobby": Op(
        request=custom_game.CustomGameBotLobbyCreate, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.set_variant_index": Op(
        request=custom_game.CustomGameVariantIndexPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.post_discord": Op(
        request=custom_game.CustomGamePostDiscord, response=reads.CustomGameDiscordQueuedRead
    ),
    "rpc.balancer.custom.set_voice_channels": Op(
        request=custom_game.CustomGameVoicePatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.voice_move": Op(
        request=custom_game.CustomGameVoiceRun, response=reads.CustomGameVoiceReportRead
    ),
    "rpc.balancer.custom.voice_return": Op(
        request=custom_game.CustomGameVoiceRun, response=reads.CustomGameVoiceReportRead
    ),
    "rpc.balancer.custom.post_signup": Op(
        request=custom_game.CustomGamePostSignup, response=reads.CustomGameDiscordQueuedRead
    ),
    "rpc.balancer.custom.transfer_host": Op(
        request=custom_game.CustomGameHostTransfer, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.add_co_host": Op(
        request=custom_game.CustomGameCoHostPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.swap_seats": Op(request=custom_game.CustomGameSeatSwap, response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.set_captain": Op(
        request=custom_game.CustomGameCaptainPatch, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.record_outcome": Op(
        request=custom_game.CustomGameRecordOutcome, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.start_match": Op(
        request=custom_game.CustomGameMatchStart, response=reads.CustomGameDetailRead
    ),
    "rpc.balancer.custom.cancel_match": Op(request=custom_game.CustomGameMatchRun, response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.undo_match": Op(response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.close": Op(response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.delete": Op(response=reads.CustomGameRead),
    "rpc.balancer.custom.hard_delete": Op(response=reads.CustomGameDeletedRead),
    "rpc.balancer.custom.draft_split": Op(response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.remove_co_host": Op(response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.delete_discord_post": Op(response=reads.CustomGameDetailRead),
    "rpc.balancer.custom.post_summary": Op(response=reads.CustomGameDiscordQueuedRead),
    # ── pickup mixes: the player's own seat, and the other reads ───────────
    "rpc.balancer.custom.self_get": Op(response=reads.CustomGameSelfRead),
    "rpc.balancer.custom.self_current": Op(response=reads.CustomGameSelfRead),
    "rpc.balancer.custom.self_join": Op(response=reads.CustomGameSelfRead),
    "rpc.balancer.custom.self_leave": Op(response=reads.CustomGameSelfRead),
    "rpc.balancer.custom.open_active": Op(response=reads.CustomGameOpenRead, response_array=True),
    "rpc.balancer.custom.hosted_active": Op(response=reads.CustomGameOpenRead, response_array=True),
    "rpc.balancer.custom.discord_view": Op(
        request=custom_game.CustomGameDiscordView, response=reads.CustomGameDiscordViewRead
    ),
    "rpc.balancer.custom.voice_options": Op(response=reads.CustomGameVoiceOptionsRead),
    "rpc.balancer.custom.ingest_status": Op(response=reads.CustomGameIngestStatusRead),
    "rpc.balancer.custom.match_history": Op(response=reads.CustomGameMatchRead, response_array=True),
    "rpc.balancer.custom.stats": Op(
        response=reads.CustomGameStatsRead,
        query_params=(
            QueryParam(
                "discipline",
                description="One enabled discipline; omitted or `all` = every game (by_role is then null).",
            ),
            QueryParam("since", description="ISO 8601 instant; only matches recorded on or after it."),
        ),
    ),
    "rpc.balancer.custom.player_record": Op(
        response=reads.CustomGamePlayerRecordRead,
        query_params=(
            QueryParam(
                "workspace_id",
                "integer",
                description="One community; omitted or `all` = every verified community that is not hidden.",
            ),
            QueryParam("discipline", required=True, description="The installed game whose mixes count."),
        ),
    ),
    "rpc.balancer.custom.rotation": Op(
        response=reads.CustomGameRotationRead,
        response_array=True,
        query_params=(
            QueryParam(
                "lobby_index",
                "integer",
                description="Which lobby to rank candidates for (0 or 1); defaults to 0.",
            ),
        ),
    ),
    # ── workspace roster + rank layers ─────────────────────────────────────
    # Ad-hoc query keys read by ``src/rpc/players.py`` (``_list_params``,
    # ``_author_to_read``, ``_author_only``) rather than a query model.
    "rpc.balancer.players.list": Op(
        response=Paginated[schemas.WorkspacePlayerRead],
        query_params=(
            QueryParam("discipline", description="Enabled discipline; defaults to the workspace's first."),
            QueryParam("page", "integer", description="1-based page, default 1."),
            QueryParam("per_page", "integer", description="Page size, clamped to 1..100, default 30."),
            QueryParam("query", description="Needle matched against the identity handle, display_name and name."),
            QueryParam(
                "author_user_id",
                "integer",
                description="Whose rank book to read into author_ranks; defaults to the caller.",
            ),
            QueryParam(
                "author_only",
                "boolean",
                description="Keep only members that read author has personally ranked.",
            ),
        ),
    ),
    "rpc.balancer.players.upsert": Op(request=schemas.WorkspacePlayerUpsert, response=schemas.WorkspacePlayerRead),
    "rpc.balancer.players.set_ranks": Op(request=schemas.WorkspacePlayerRanksWrite),
    "rpc.balancer.players.summary": Op(
        query_params=(
            QueryParam(
                "author_user_id",
                "integer",
                description="Whose rank book author_total counts; defaults to the caller.",
            ),
        )
    ),
    # ── the flat rank overview (read-only, team.update) ────────────────────
    "rpc.balancer.ranks.list": Op(
        response=Paginated[schemas.RankOverviewRow],
        query_params=(
            QueryParam("discipline", description="One enabled discipline; omitted = every enabled discipline."),
            QueryParam("page", "integer", description="1-based page, default 1."),
            QueryParam("per_page", "integer", description="Page size, clamped to 1..200, default 50."),
            QueryParam("player_id", "integer", description="Only this players.user id."),
            QueryParam("q", description="Needle matched against the identity handle, display_name and name."),
            QueryParam(
                "layer",
                array=True,
                description=f"Repeatable. One of {list(LAYERS)}; defaults to the current layers {list(CURRENT_LAYERS)}.",
            ),
            QueryParam("author_user_id", "integer", array=True, description="Repeatable. Only these authors/hosts."),
            QueryParam("role", array=True, description="Repeatable rated module role code; requires discipline."),
            QueryParam(
                "div_min",
                "integer",
                description="Best division kept: a tier number on the workspace grid of the game, 1 = top, "
                "inclusive; requires discipline.",
            ),
            QueryParam(
                "div_max",
                "integer",
                description="Worst division kept: a tier number on the workspace grid of the game, 1 = top, "
                "inclusive (ranks below the floor tier count in it); requires discipline. div_min > div_max is a 400.",
            ),
            QueryParam(
                "differs_from_canon",
                "boolean",
                description="Keep only author rows whose canon_diff IS DISTINCT FROM 0.",
            ),
            QueryParam("date_from", description="ISO-8601 lower bound on `at`."),
            QueryParam("date_to", description="ISO-8601 upper bound on `at`."),
            QueryParam("sort", description=f"One of {list(SORTS)}; default display_name."),
            QueryParam("order", description="asc|desc, default asc."),
        ),
    ),
    # ── the caller's own mix solver knobs ──────────────────────────────────
    "rpc.balancer.prefs.get": Op(response=schemas.UserMixPreferencesRead),
    "rpc.balancer.prefs.upsert": Op(request=schemas.UserMixPreferencesUpsert, response=schemas.UserMixPreferencesRead),
}
