"""What ``rpc.balancer.custom.*`` answers, as the site and the bot read it.

Instants are strings in ``datetime.isoformat``'s spelling and Discord ids are strings of digits (a snowflake outgrows a
JavaScript number). A key a read does not know is absent, never null: each read of a mix has a model of its own.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Literal, NotRequired, TypedDict

from pydantic import BaseModel, ConfigDict, Field, SkipValidation, WithJsonSchema, with_config

from shared.core.enums import MixParticipation, MixRatingMode, MixRoleSelectionMode, MixSelfSignup, MixStatus
from shared.schemas.identity import PersonDisplayRead, PlayerIdentityRead
from shared.schemas.role import RoleRef
from shared.schemas.roster_slots import RosterShapeRead
from src.domain.mix_rotation import RotationReason, RotationStatus
from src.domain.mix_stats import Outcome
from src.schemas.ranks import RankSource

__all__ = (
    "CustomGameBanRead",
    "CustomGameBotLobbyRead",
    "CustomGameCoHostRead",
    "CustomGameDeletedRead",
    "CustomGameDetailRead",
    "CustomGameDiscordPostRead",
    "CustomGameDiscordQueuedRead",
    "CustomGameDiscordViewRead",
    "CustomGameEveningRead",
    "CustomGameIngestStatusRead",
    "CustomGameLineup",
    "CustomGameLiveSeatRead",
    "CustomGameLobbyDetailRead",
    "CustomGameLobbyRead",
    "CustomGameLobbyRowRead",
    "CustomGameMapRead",
    "CustomGameMatchRead",
    "CustomGameMatchTeamRead",
    "CustomGameOpenRead",
    "CustomGamePageRead",
    "CustomGamePickRead",
    "CustomGamePlayerRead",
    "CustomGamePlayerRecordRead",
    "CustomGameRead",
    "CustomGameRotationRead",
    "CustomGameRowRead",
    "CustomGameSelfRead",
    "CustomGameSettingsRead",
    "CustomGameStatsRead",
    "CustomGameVoiceOptionsRead",
    "CustomGameVoiceReportRead",
)

_Instant = Annotated[str, WithJsonSchema({"type": "string", "format": "date-time"})]
LobbyState = Literal["idle", "ready", "pregame", "live", "draft_setup", "draft_live"]


class _Read(BaseModel):
    #: A key a service answers and no model names is a mistake here, not something to drop on the way out.
    model_config = ConfigDict(extra="forbid")


# ── a lobby's stored lineup ────────────────────────────────────────────────
# The solver's document, sent as it was stored: documents of every past release are still read, so nothing is validated,
# and a key no model names goes out all the same.
_stored = with_config(ConfigDict(extra="allow"))


@_stored
class CustomGameLineupPlayer(TypedDict):
    name: str | None
    is_captain: bool
    is_flex: bool
    role_preferences: list[str]
    #: Role bucket -> the rating the player sits at in it.
    ratings: dict[str, int | float]
    sub_roles: NotRequired[dict[str, str]]
    #: The open ranks behind a ranker mix's effective ``ratings``.
    open_ratings: NotRequired[dict[str, int | float]]
    #: The member's name now; absent once they have left. Detail reads only.
    display: NotRequired[PersonDisplayRead]


@_stored
class CustomGameLineupTeam(TypedDict):
    id: int | None
    average_mmr: int | float | None
    total_rating: int | float | None
    format_violations: list[str]
    format_advisories: list[str]
    #: Role bucket -> the keys of the document's ``players`` seated in it.
    roster: dict[str, list[str]]
    #: Detail reads always name one; a stored option older than captains has none.
    captain_member_id: NotRequired[int | None]


@_stored
class CustomGameLineupAnnotation(TypedDict):
    """One soft rule's verdict: the rule as the run scored it, and each team's groups of players."""

    rule: dict[str, str | int | float | list[int]]
    teams: list[list[list[str]]]
    #: The host moved players between the groups.
    manual: NotRequired[bool]


@_stored
class CustomGameLineupVariant(TypedDict):
    teams: list[CustomGameLineupTeam]
    #: Metric code -> value; ``mix_balancer_rules`` is a penalty per rule. Null: a hand edit made it meaningless.
    statistics: dict[str, int | float | dict[str, int | float] | None]
    benched: list[str]
    #: Rule kind -> its verdict; absent without rules.
    annotations: NotRequired[dict[str, CustomGameLineupAnnotation]]


@_stored
class CustomGameRoleSupply(TypedDict):
    role: str
    supply: int
    demand: int
    flex_supply: int


@_stored
class CustomGameFeasibility(TypedDict):
    total_slots: int
    structural_min_off_role: int
    flex_player_count: int
    roles: list[CustomGameRoleSupply]


@_stored
class CustomGameLineup(TypedDict):
    #: ``draft`` when captains picked it; absent for a balance.
    source: NotRequired[str]
    #: Workspace member id -> the player.
    players: dict[str, CustomGameLineupPlayer]
    feasibility: CustomGameFeasibility | None
    variants: list[CustomGameLineupVariant]


# ── a mix ──────────────────────────────────────────────────────────────────


class CustomGameSettingsRead(_Read):
    points_per_win: int = Field(description="0: no points, or the ranker moves the ranks.")
    rating_mode: MixRatingMode
    team_names: dict[str, str] = Field(description="Host overrides by team index, `lobby_index * 2 + team`.")
    workspace_discord_channel_id: str | None


class CustomGameCoHostRead(_Read):
    user_id: int = Field(description="auth.user id.")
    display_name: str | None


class CustomGameBotLobbyRead(_Read):
    party_code: str
    created_at: _Instant
    expires_at: _Instant = Field(description="When the party's bot leaves.")
    match_id: str | None = Field(description="Once the source reported it.")


class CustomGameLiveSeatRead(_Read):
    id: int
    slot: int
    name: str


class CustomGameLobbyRead(_Read):
    lobby_index: int
    selected_variant_index: int
    next_map_id: int | None
    lobby_code: str | None
    balanced_at: _Instant | None
    team1_voice_channel_id: str | None
    team2_voice_channel_id: str | None
    live_encounter_id: int | None = Field(description="The match on the floor: started, not recorded or cancelled.")
    bot_lobby: CustomGameBotLobbyRead | None


class CustomGameLobbyRowRead(CustomGameLobbyRead):
    matches_count: int


class CustomGameLobbyDetailRead(CustomGameLobbyRowRead):
    balance_result: SkipValidation[CustomGameLineup | None]
    lineup_recorded: bool = Field(description="False while a balanced lineup has not been played.")
    state: LobbyState
    draft_session_id: int | None
    live_started_at: _Instant | None = Field(description="The match's start, or a live draft's first pick clock.")
    live_seats: list[CustomGameLiveSeatRead]
    opener_index: int | None = Field(description="The lineup team (0/1) that bans first in the next match.")
    live_ban_preset: str | None


class CustomGameDiscordPostRead(_Read):
    id: int
    slot: str = Field(description="`signup`, `lineup:<lobby>:<match>` or `summary`.")
    kind: str = Field(description="`mix.signup`, `mix.lineup` or `mix.summary`.")
    status: Literal["pending", "posted", "failed", "deleting", "lost"]
    url: str | None
    error: str | None
    created_at: _Instant | None


class CustomGameEveningPlayerRead(_Read):
    workspace_member_id: int
    display: PersonDisplayRead
    games: int
    wins: int
    rank_change: int | None = Field(description="Null unless points moved the ranks.")
    stats: dict[str, float] | None


class CustomGameEveningRead(_Read):
    matches: int
    rank_by: MixRatingMode | None
    stat_codes: list[str]
    stat_matches: int
    players: list[CustomGameEveningPlayerRead]


class CustomGameRead(_Read):
    """A mix without its lineup."""

    id: int
    workspace_id: int
    discipline: str
    host_user_id: int | None
    host_display_name: str | None
    co_hosts: list[CustomGameCoHostRead]
    name: str
    status: MixStatus
    starts_at: _Instant | None
    settings: CustomGameSettingsRead
    lobby_count: int
    #: A ``Sequence`` so that each read can narrow it to its own lobby model.
    lobbies: Sequence[CustomGameLobbyRead]
    bot_lobby_region: str | None
    self_signup: MixSelfSignup
    self_role_edit: bool
    hero_ban_preset: str | None
    hero_fearless: bool
    hero_ban_seconds: int | None
    hero_pick_seconds: int | None
    hero_free_order: bool
    hero_captains_only: bool
    team_formation: Literal["balance", "draft"]
    draft_pick_seconds: int
    general_voice_channel_id: str | None
    discord_posts: list[CustomGameDiscordPostRead]
    matches_count: int
    last_match_at: _Instant | None
    created_at: _Instant | None
    roster_shape: RosterShapeRead | None = Field(description="The single-mix read's; null elsewhere.")
    evening: CustomGameEveningRead | None = Field(description="A completed mix's results, in the single-mix read.")


class CustomGameMapRead(_Read):
    name: str
    image_path: str | None


class CustomGameRowRead(CustomGameRead):
    """A mix as the directory lists it."""

    lobbies: Sequence[CustomGameLobbyRowRead]
    players_count: int = Field(description="Distinct members seated across the recorded matches.")
    roster_count: int
    maps: list[CustomGameMapRead] = Field(description="The newest distinct maps played, at most 4.")
    maps_count: int


class CustomGamePageRead(_Read):
    items: list[CustomGameRowRead]
    next_before_id: int | None


class CustomGamePlayerRead(_Read):
    id: int
    workspace_member_id: int
    player_id: int | None
    display_name: str | None
    display: PersonDisplayRead
    identity: PlayerIdentityRead | None
    sort_order: int
    participation: MixParticipation
    role_selection_mode: MixRoleSelectionMode
    is_flex: bool
    away: bool
    current_lobby: int | None
    lobby_pin: int | None
    roles: list[RoleRef] | None = Field(description="Null: every ranked role plays.")
    ranks: dict[str, int] = Field(description="Role code -> the rank a balance would use.")
    rank_sources: dict[str, RankSource]
    author_ranks: dict[str, int] = Field(description="The host's own book alone.")


class CustomGameDetailRead(CustomGameRead):
    """One mix in full: what the single-mix read and every write answer."""

    lobbies: Sequence[CustomGameLobbyDetailRead]
    players: list[CustomGamePlayerRead]


class CustomGameDeletedRead(_Read):
    id: int


class CustomGameOpenRead(_Read):
    id: int
    name: str
    lobby_count: int
    discipline: str


# ── its recorded matches ───────────────────────────────────────────────────


class CustomGameMatchTeamRead(_Read):
    slot: int
    name: str
    score: int


class CustomGameBanRead(_Read):
    slot: int
    item_id: int


class CustomGamePickRead(_Read):
    slot: int
    member_id: int
    name: str
    item_id: int


class CustomGameMatchRead(_Read):
    id: int = Field(description="The match's encounter id.")
    lobby_index: int
    teams: list[CustomGameMatchTeamRead]
    winner_slot: int | None = Field(description="Null: a draw.")
    bans: list[CustomGameBanRead]
    picks: list[CustomGamePickRead]
    map_id: int | None
    map_name: str | None
    map_image_path: str | None
    points_per_win_applied: int | None
    rank_change: MixRatingMode | None = Field(description="What moved the ranks; null when nothing did.")
    recorded_by: int | None = Field(description="players.user id.")
    recorded_at: _Instant | None
    stats_match_id: int | None
    log_state: Literal["processing", "failed"] | None
    match_search: Literal["searching", "not_found"] | None
    match_search_error: str | None
    match_search_next_attempt_at: _Instant | None


class CustomGameRotationRead(_Read):
    workspace_member_id: int
    status: RotationStatus
    reason: RotationReason
    consecutive_sat: int
    consecutive_played: int
    games_played: int


# ── results across mixes ───────────────────────────────────────────────────


class CustomGameTallyRead(_Read):
    games: int
    wins: int
    losses: int
    draws: int


class CustomGameFormRead(_Read):
    outcome: Outcome
    match_id: int
    played_at: _Instant
    recorded_at: _Instant


class CustomGameMemberStatsRead(_Read):
    workspace_member_id: int
    player_id: int | None
    display_name: str | None
    identity: PlayerIdentityRead | None
    display: PersonDisplayRead
    games: int
    wins: int
    losses: int
    draws: int
    win_rate: float = Field(description="A share, 0..1.")
    streak: int = Field(description="+n wins or -n losses in a row from the newest match.")
    last_played_at: _Instant | None
    by_role: dict[str, CustomGameTallyRead] | None = Field(description="Null across games.")
    form: list[CustomGameFormRead]


class CustomGameStatsRead(_Read):
    since: _Instant | None
    members: list[CustomGameMemberStatsRead]
    mixes: int
    matches: int


class CustomGamePlayerResultRead(_Read):
    outcome: Outcome
    custom_game_id: int
    mix_name: str
    played_at: _Instant


class CustomGamePlayerRecordRead(_Read):
    games: int
    wins: int
    place: int | None
    ranked: int
    min_games: int
    last: list[CustomGamePlayerResultRead]


# ── the caller's own seat ──────────────────────────────────────────────────


class CustomGameSeatDivisionRead(_Read):
    name: str
    slug: str | None


class CustomGameSeatRankChangeRead(_Read):
    role: str
    before: int
    after: int


class CustomGameSeatRead(_Read):
    participation: MixParticipation
    roles: list[RoleRef] | None = Field(description="Null: every ranked role plays.")
    is_flex: bool
    ranks: dict[str, int | None]
    divisions: dict[str, CustomGameSeatDivisionRead | None]
    workspace_member_id: int
    away: bool
    current_lobby: int | None
    voice_url: str | None
    last_rank_change: CustomGameSeatRankChangeRead | None
    evening_rank_change: int | None


class CustomGameSelfPolicyRead(_Read):
    can_join: bool
    can_leave: bool
    can_edit_roles: bool
    can_set_away: bool
    join_blocker: str | None = Field(description="A machine code; null while the action is open.")
    edit_blocker: str | None
    away_blocker: str | None


class CustomGameSelfRead(_Read):
    custom_game_id: int
    name: str
    status: MixStatus
    self_signup: MixSelfSignup
    self_role_edit: bool
    lobby_count: int
    discipline: str
    seat: CustomGameSeatRead | None = Field(description="Null: not on the roster.")
    unranked_roles: list[str]
    policy: CustomGameSelfPolicyRead


class CustomGameIngestPlayerRead(_Read):
    active: bool
    last_upload_at: _Instant | None


class CustomGameIngestStatusRead(_Read):
    window_days: int
    players: dict[str, CustomGameIngestPlayerRead | None] = Field(description="By player id; null = unknown.")


# ── Discord ────────────────────────────────────────────────────────────────


class CustomGameDiscordQueuedRead(_Read):
    status: Literal["queued"]
    channel_id: str


class CustomGameVoiceChannelRead(_Read):
    id: str
    name: str
    missing_permissions: list[str] | None


class CustomGameVoiceOptionsRead(_Read):
    category_id: str | None
    category_missing_permissions: list[str] | None
    general: list[CustomGameVoiceChannelRead]
    team: list[CustomGameVoiceChannelRead]
    error: str | None


class CustomGameVoiceResultRead(_Read):
    workspace_member_id: int | None
    name: str
    status: str = Field(
        description="`moved`, `not_in_voice`, `no_discord_link`, `missing_permission`, `channel_outside_category`, "
        "`not_configured` or `failed`."
    )
    channel_id: str | None


class CustomGameVoiceReportRead(_Read):
    moved: int
    results: list[CustomGameVoiceResultRead]


class CustomGameCardPlayerRead(_Read):
    name: str
    role: str | None = Field(description="A role code, or `flex`.")
    benched: bool
    rank: int | None
    away: bool


class CustomGameCardLobbyRead(_Read):
    lobby_index: int
    state: LobbyState
    live_started_at: _Instant | None


class CustomGameSignupCardRead(_Read):
    mix_name: str
    host_name: str | None
    self_signup: MixSelfSignup
    status: MixStatus
    lobby_count: int
    starts_at: _Instant | None
    players: list[CustomGameCardPlayerRead]
    lobbies: list[CustomGameCardLobbyRead]
    updated_at: _Instant


class CustomGameLineupCardRead(_Read):
    lobby_index: int
    match_number: int
    current: bool = Field(description="False: the bot leaves the card as it is, and the facts below are null.")
    variant: SkipValidation[CustomGameLineupVariant | None]
    players: SkipValidation[dict[str, CustomGameLineupPlayer] | None]
    team_names: dict[str, str] | None
    next_map: tuple[str, str | None] | None = Field(description="The map's name and its mode's.")
    map_image: str | None
    lobby_code: str | None
    points_per_win: int | None
    lobby_label: str | None
    mention_user_ids: list[str]
    voice_target: str


class CustomGameSummaryPlayerRead(_Read):
    name: str
    games: int
    wins: int
    rank_change: int | None


class CustomGameSummaryCardRead(_Read):
    matches: int
    players: list[CustomGameSummaryPlayerRead]


class CustomGameDiscordViewRead(_Read):
    """What discord-service renders a mix's cards from."""

    custom_game_id: int
    workspace_id: int
    status: MixStatus
    board_url: str
    discipline: str
    signup: CustomGameSignupCardRead
    lineups: list[CustomGameLineupCardRead]
    summary: CustomGameSummaryCardRead | None
