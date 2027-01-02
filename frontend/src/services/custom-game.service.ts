import { apiFetch } from "@/lib/api/fetch";
import { scopeQuery, type StatsScope } from "@/lib/site/stats-scope";
import type { RosterShape } from "@/lib/roster/shape";
import type { RoleRef } from "@/lib/roster/team-format";
import type { DiscordVoicePermission } from "@/types/discord.types";
import type { PlayerIdentity } from "@/types/identity.types";
import type { PersonDisplay } from "@/types/user.types";
import type { MatchImport, MatchImportInput } from "@/types/encounter.types";
import type { MixRatingMode } from "@/services/mix-preferences.service";

/** Where an effective rank came from, strongest first. */
export type RankSource = "author" | "workspace" | "native";

/**
 * One row of a mix lineup, self-describing so the lineup never has to guess a
 * name from a separately paginated pool query.
 *
 * Ranks come from three layers and the row carries enough to tell them apart:
 * `ranks` is what balance will actually use, `rank_sources` says which layer won
 * (this host's own book > the workspace canon > Overwatch), and `author_ranks`
 * is this host's book alone so the sheet can edit it without mistaking an
 * inherited value for their own. There is deliberately no per-mix pin: a rank
 * that only existed inside one mix was invisible everywhere else it mattered.
 */
/** Where a lineup row stands: one field, three states, no impossible pair. */
export type MixParticipation = "must_play" | "pool" | "benched";

/**
 * How `roles` is read. `all_ranked` means the server derives the playable roles
 * from whatever this row is ranked for (`roles` is `null`); `explicit` means
 * `roles` is the host's own ordered list -- an empty list included, which is
 * "plays nothing" rather than "plays everything".
 */
type MixRoleSelectionMode = "all_ranked" | "explicit";

export type CustomGamePlayer = {
  id: number;
  workspace_member_id: number;
  /** `players.user.id`: rank history reads the player by it, never by a handle lookup. */
  player_id: number | null;
  display_name: string | null;
  /** The name to show: this mix's game name for the person (the server resolves it). `display_name`/`identity` stay data. */
  display: PersonDisplay;
  identity: PlayerIdentity | null;
  sort_order: number;
  participation: MixParticipation;
  role_selection_mode: MixRoleSelectionMode;
  /** Every role this row has a rank for is treated as equally preferred by
   * the solver, so `roles`'s order stops mattering as a priority hint --
   * mirrors the tournament balancer's flex flag (`Player.is_flex`). */
  is_flex: boolean;
  /** Stepped away (spec §7.4): in no lobby's seated set until back; the must-play mark waits for them. */
  away: boolean;
  /**
   * Which lobby this player is seated in right now, derived server-side from
   * the selected variant of each lobby; `null` means waiting for a seat.
   * Detail reads only.
   */
  current_lobby?: number | null;
  /** The host's own tie to a lobby, independent of where the balance seated them. */
  lobby_pin?: number | null;
  /** `null` only when `role_selection_mode === "all_ranked"`. */
  roles: RoleRef[] | null;
  ranks: Record<string, number>;
  rank_sources: Record<string, RankSource>;
  author_ranks: Record<string, number>;
};

type CustomGameStatus = "draft" | "balanced" | "completed" | "cancelled";

/**
 * How a match ended. `winner` is a 1-based team number, `null` a draw.
 */
export type CustomGameOutcome = {
  winner: 1 | 2 | null;
};

/** An account with the same write access as the mix's host. */
type CustomGameCoHost = {
  /** `auth.user.id` -- the identity every write endpoint addresses, host included. */
  user_id: number;
  display_name: string | null;
};

/**
 * What the mix itself still carries. Each one is a stored fact with its own
 * type -- there is no config blob to parse, and no key that can silently mean
 * two things.
 *
 * Solver knobs and the rank points a win is worth, one number per game, live on
 * the host's account (`/api/v1/balancer/me/mix-preferences`); the team format is
 * frozen on the mix and the Discord target belongs to its workspace.
 */
export type CustomGameSettings = {
  /**
   * The rank points a win is worth: the host's own number for this mix's game,
   * resolved server-side and written by `setPointsPerWin`. Always a number --
   * `0` is off (and what the ranker reads as), and recording a result then
   * moves no rank by points.
   */
  points_per_win: number;
  /** How a recorded result moves the ranks: by the number above, or by the ranker's own formula. */
  rating_mode: MixRatingMode;
  /** Host overrides keyed by 0-based team index. Absent index = computed default. */
  team_names: Record<string, string>;
  /**
   * The workspace-wide mix channel -- where `postToDiscord` sends the matchup,
   * and the only channel a mix can post to. Set by workspace admins in the
   * workspace's Discord settings; `null` means the workspace named none and
   * there is nothing to post to.
   */
  workspace_discord_channel_id: string | null;
};

/**
 * A lobby's stage, derived server-side and never stored (spec §5): `pregame` while a started match's ban room runs;
 * `draft_setup` / `draft_live` while the lobby's captain draft waits or runs.
 */
export type MixLobbyState = "idle" | "ready" | "pregame" | "live" | "draft_setup" | "draft_live";

/** The bot-created in-game party of a lobby's LIVE match; the bot leaves 15 minutes after `created_at`. */
export type MixBotLobby = {
  party_code: string;
  created_at: string;
  expires_at: string;
  /** The match id the party's match started with, once known; null before. */
  match_id: string | null;
};

/** `GET .../ingest-status`: per roster `player_id`, `null` = unknown (the source did not answer). */
export type MixIngestStatus = {
  window_days: number;
  players: Record<string, { active: boolean; last_upload_at: string | null } | null>;
};

/**
 * One lobby of a mix — the four columns that used to sit on the mix itself
 * (`custom_game_lobby`). A mix always has exactly `lobby_count` of them, so
 * lobby 0 is an ordinary row rather than a special case, and every further
 * lobby carries its own document, its own pager position and its own next map.
 */
export type CustomGameLobby = {
  /** 0-based: 0 = A … 5 = F. Also the offset of this lobby's team names: `lobby_index * 2 + team`. */
  lobby_index: number;
  /**
   * The solver's own document for this lobby's last balance, or `null` before
   * one. Detail reads only -- `list` rows leave it out (it runs to megabytes).
   */
  balance_result?: unknown;
  /** Which option of this lobby's `balance_result` the mix is showing. */
  selected_variant_index: number;
  /** The map this lobby's next match is played on; cleared by recording it. */
  next_map_id: number | null;
  /** The in-game lobby's join code the host shared, or `null`. Kept across matches until the host changes it. */
  lobby_code: string | null;
  /** The bot's party for this lobby's current live match, or `null`. */
  bot_lobby?: MixBotLobby | null;
  /** When this lobby was last balanced, or `null` while it never was. */
  balanced_at: string | null;
  /**
   * The voices this lobby's two teams are moved into (`^\d{1,20}$` snowflakes,
   * `null` while unpicked). Both list and detail reads carry them: the list is
   * how the page tells which voices the workspace's other mixes already took.
   */
  team1_voice_channel_id: string | null;
  team2_voice_channel_id: string | null;
  /**
   * `false` when this lobby has been balanced and no match of its own has been
   * recorded since -- the lineup on screen is still unplayed, so anything that
   * would overwrite it asks first. Detail reads only.
   */
  lineup_recorded?: boolean;
  /** How many matches this lobby has recorded. Both reads: the directory names the game a lobby is on. */
  matches_count?: number;
  /** The match this lobby has on the floor -- started, not yet recorded or cancelled; `null` when none. */
  live_encounter_id: number | null;
  /**
   * `live` while a match is on, `pregame` while its bans run, `ready` while a lineup is shown, `idle` otherwise.
   * Detail reads only.
   */
  state?: MixLobbyState;
  /**
   * When the match started (Pre-game included), or a live draft's first pick clock: the cards' elapsed clock. Detail
   * reads only.
   */
  live_started_at?: string | null;
  /** The live match's participations in slot order (slot 1 bans first). Detail reads only. */
  live_seats?: { id: number; slot: number; name: string }[];
  /** The ban preset the live match started on (Start froze it); null without bans or a match. Detail reads only. */
  live_ban_preset?: string | null;
  /** The lineup team (0/1) that bans first in the next match; null without bans. Detail reads only. */
  opener_index?: number | null;
  /** The lobby's running captain draft (setup or live); null otherwise. Detail reads only. */
  draft_session_id?: number | null;
};

/**
 * One Discord message the platform posted on a mix's behalf -- a
 * `discord_message` row of subject `mix:<id>`. `slot` says which post it is:
 * `signup`, `lineup:<lobby_index>:<game number>` for a lineup card, or `summary` once the mix is over.
 * `lost` is server-derived: still `pending` past the bot queue's TTL, so the
 * command expired before the bot ever saw it.
 */
export type CustomGameDiscordPost = {
  id: number;
  slot: string;
  kind: "mix.signup" | "mix.lineup" | "mix.summary";
  status: "pending" | "posted" | "failed" | "deleting" | "lost";
  /** Jump link once posted; `null` before that or while the workspace has no guild id. */
  url: string | null;
  /** Discord's refusal text when the post failed (usually missing channel permissions). */
  error: string | null;
  created_at: string;
};

/** What a finished mix came to, its players in the server's order: by wins, then by their share. */
export type MixEvening = {
  matches: number;
  /**
   * What moved the ranks. `points`: every `rank_change` is public. `ranker`: none is, and a player reads their own
   * total in `MixSelfSeat.evening_rank_change`. `null`: nothing moved.
   */
  rank_by: MixRatingMode | null;
  /** The game's stats worth a column; empty while no match has statistics. */
  stat_codes: string[];
  /** How many of the matches have statistics. */
  stat_matches: number;
  players: {
    workspace_member_id: number;
    display: PersonDisplay;
    games: number;
    wins: number;
    rank_change: number | null;
    stats: Record<string, number> | null;
  }[];
};

/** How a mix's lobbies form their teams by default (spec §4.3). */
export type MixTeamFormation = "balance" | "draft";

/** A header write of the mix's hero room: the preset always, the rest only when sent (an omitted one is unchanged). */
export type HeroRoomPatch = {
  hero_ban_preset: string | null;
  hero_fearless?: boolean;
  hero_ban_seconds?: number | null;
  hero_pick_seconds?: number | null;
  hero_free_order?: boolean;
  hero_captains_only?: boolean;
};

export type CustomGame = {
  id: number;
  workspace_id: number;
  discipline: string;
  host_user_id: number;
  /** Extra workspace members who write this mix exactly like the host (see `custom.add_co_host`). */
  co_hosts: CustomGameCoHost[];
  host_display_name: string | null;
  name: string;
  status: CustomGameStatus;
  settings: CustomGameSettings;
  created_at: string | null;
  /** When the host plans to begin; `null` = not scheduled. Optional only so older fixtures can omit it. */
  starts_at?: string | null;
  /** How many lobbies this mix runs at once; 6 is the ceiling (CHECK server-side). */
  lobby_count: number;
  /** The viewer's remembered bot-lobby region for this discipline; `null` when none or anonymous. */
  bot_lobby_region?: string | null;
  /**
   * This mix's lobbies, ordered by `lobby_index` -- exactly `lobby_count` of
   * them. The balance document, the pager position and the next map all live
   * here now; the mix itself carries none of the three.
   */
  lobbies: CustomGameLobby[];
  /**
   * The mix's resolved team composition -- the host's own shape preference,
   * else the workspace default, else the built-in Overwatch 5v5 shape.
   */
  roster_shape: RosterShape | null;
  /** How many matches this mix has recorded -- the list's activity read, without loading the history. */
  matches_count: number;
  /** When the newest match was recorded, or `null` while none has been. */
  last_match_at: string | null;
  /** Whether players may sign themselves up, and where a signup lands. */
  self_signup: MixSelfSignup;
  /** Whether a player on the roster may reorder their own roles and flex. */
  self_role_edit: boolean;
  /** The hero ban preset the next Start opens a room on; null = no bans (spec §4.3). */
  hero_ban_preset: string | null;
  /** Fearless (spec §11.4): a player never picks a hero they played earlier in this mix. */
  hero_fearless: boolean;
  /** The hero room's clock per ban (and protect) / per pick step in seconds (10..600); null = the preset's own. */
  hero_ban_seconds: number | null;
  hero_pick_seconds: number | null;
  /** A turn-by-turn pick is for whichever teammate still without a hero the picker taps; off, lineup order. */
  hero_free_order: boolean;
  /** Only a team's captain (or a host) picks its heroes, for any teammate; off, each player also picks their own. */
  hero_captains_only: boolean;
  /** How the lobbies form teams by default: the balancer, or a captain draft (spec §4.3). */
  team_formation: MixTeamFormation;
  /** A mix draft's pick clock in seconds (10..600). */
  draft_pick_seconds: number;
  /**
   * The voice everyone waits in and is returned to, picked from the
   * workspace's general voices (`mix_general_voice_channel_ids`).
   */
  general_voice_channel_id: string | null;
  /**
   * Every Discord message the platform posted for this mix (signup card,
   * lineup cards), oldest first, minus the ones already deleted. Optional
   * only so fixtures predating the posts can omit it -- the server always
   * sends the list.
   */
  discord_posts?: CustomGameDiscordPost[];
  /** A finished mix's results; `null` while it runs, once cancelled and without a recorded match. Detail reads only. */
  evening?: MixEvening | null;
  players?: CustomGamePlayer[];
};

/** A map a mix has played, as the directory row previews it. */
type MixMapPreview = { name: string; image_path: string | null };

/** A directory row: the mix plus the activity columns only the list read computes. */
export type CustomGameListItem = CustomGame & {
  /** Distinct members seated across the mix's recorded rounds. */
  players_count: number;
  /** Rows on the mix's current roster -- who signed up, seated or not. */
  roster_count: number;
  /** Distinct maps played, most recently played first, at most 4. */
  maps: MixMapPreview[];
  /** Every distinct map played; `maps_count - maps.length` is the "+N" past the previews. */
  maps_count: number;
};

/** `open` = draft or balanced; `history` = completed or cancelled. */
type MixListStatus = "open" | "history";

export type MixListFilter = {
  status?: MixListStatus;
  /** Substring of the mix name or the host's name; empty = no filter. */
  q?: string;
  /** 1..100, server default 30. */
  limit?: number;
  /** Keyset cursor: only mixes with a smaller id. */
  before_id?: number | null;
};

/** One page of the directory, newest first. `next_before_id` is the cursor for the next page, `null` on the last. */
export type MixListPage = {
  items: CustomGameListItem[];
  next_before_id: number | null;
};

/** One voice channel of the workspace's mix category, with the bot's gaps on it. */
export type MixVoiceChannel = {
  id: string;
  name: string;
  /** `null` when Discord was not asked about it; an empty list means nothing is missing. */
  missing_permissions: DiscordVoicePermission[] | null;
};

/**
 * The voices a mix may pick, read from the workspace's category. `error` is
 * Discord's own refusal: the category stays configured, it just could not be
 * listed right now.
 */
export type MixVoiceOptions = {
  category_id: string | null;
  category_missing_permissions: DiscordVoicePermission[] | null;
  /** Voices the workspace calls general -- where players wait and are returned to. */
  general: MixVoiceChannel[];
  /** Every other voice of the category: what a lobby's two teams are moved into. */
  team: MixVoiceChannel[];
  error: string | null;
};

/** What became of one player in a move or a return. */
export type MixVoiceStatus =
  | "moved"
  | "not_in_voice"
  | "no_discord_link"
  | "missing_permission"
  | "channel_outside_category"
  | "not_configured"
  | "failed";

/** One move or return, player by player. `moved` counts the `moved` rows. */
export type MixVoiceReport = {
  moved: number;
  results: {
    workspace_member_id: number | null;
    name: string;
    status: MixVoiceStatus;
    channel_id: string | null;
  }[];
};

/** The mix's whole voice setup: the endpoint replaces it rather than patching a field. */
export type MixVoicePatch = {
  general_voice_channel_id: string | null;
  lobbies: {
    lobby_index: number;
    team1_voice_channel_id: string | null;
    team2_voice_channel_id: string | null;
  }[];
};

/** One team of a recorded round, by slot (1 = the team that banned first; the lineup's first team in a mix without bans). */
type CustomGameMatchTeam = { slot: number; name: string; score: number };

/**
 * One round recorded by `recordOutcome` -- an encounter owned by the mix. `teams` is in slot order;
 * `winner_slot` is null for a draw. `recorded_by` is the recorder's player id.
 */
export type CustomGameMatch = {
  id: number;
  teams: CustomGameMatchTeam[];
  winner_slot: number | null;
  map_id: number | null;
  map_name: string | null;
  map_image_path: string | null;
  recorded_by: number | null;
  recorded_at: string | null;
  /** Which lobby of the mix played it (0-based, 0 = A). A one-lobby mix records only 0. */
  lobby_index: number;
  /** The rank points this round moved each player by; null for a draw or no adjustment. Undo rolls back by this. */
  points_per_win_applied: number | null;
  /** What moved the ranks: the flat points above, or the ranker (each player by their own amount). Null: nothing did. */
  rank_change: MixRatingMode | null;
  /** The hero bans, in the order they were made (spec §8.4). */
  bans: { slot: number; item_id: number }[];
  /** Each player's hero, in pick order (spec §11.6). */
  picks: { slot: number; member_id: number; name: string; item_id: number }[];
  /** The parsed log's stats match bound to this round (newest if several); null while there is none. */
  stats_match_id: number | null;
  /** Why a round with no stats yet shows a chip: its newest log or match import is still coming, or could not be bound. */
  log_state: "processing" | "failed" | null;
  /**
   * The round's match looked up by its players (a game whose matches can be found that way): still looking, or given
   * up so the host files the id by hand. Null otherwise, and once there are stats.
   */
  match_search: "searching" | "not_found" | null;
  /**
   * Why the search is not done: while `searching` `no_match_yet` | `source_unavailable`; for `not_found`
   * `no_linked_accounts`, `not_found_in_window`, `ambiguous: <ids>` or the source's own refusal. Null otherwise.
   */
  match_search_error: string | null;
  /** When the next search attempt is due; only while `searching`. */
  match_search_next_attempt_at?: string | null;
};

/** Patch semantics: an omitted key is left untouched on the server. */
export type CustomGamePlayerPatch = {
  participation?: MixParticipation;
  roles?: RoleRef[] | null;
  is_flex?: boolean;
  away?: boolean;
  /**
   * Which lobby this player is tied to, or `null` for "wherever the balance
   * puts them". Host-only, and 422 on a mix that runs one lobby.
   */
  lobby_pin?: number | null;
};

/**
 * Whether players may sign themselves up, and where they land when they do --
 * one column with exactly three states (`custom_game.self_signup`), so
 * "closed but benched" cannot be expressed at all.
 */
export type MixSelfSignup = "closed" | "pool" | "benched";

/**
 * Why a self-action is refused, exactly as `mix_self_policy` names it. The wire
 * carries the code, never a sentence: the site renders it per locale
 * (`mixes.self.blocker.*`) and the bot renders the same code its own way.
 */
export type MixSelfBlocker =
  | "mix_closed"
  | "discord_not_linked"
  | "battlenet_not_linked"
  | "riot_not_linked"
  | "steam_not_linked"
  | "player_not_linked"
  | "self_join_denied"
  | "already_joined"
  | "not_on_roster"
  | "signup_closed"
  | "roster_full"
  | "role_edit_off";

/** The caller's own roster row, or `null` when they are not in the lineup. */
export type MixSelfSeat = {
  participation: MixParticipation;
  /** `null` is the `all_ranked` mode -- every role this player has a rank for. */
  roles: RoleRef[] | null;
  is_flex: boolean;
  /** The caller's own member id: how the board finds them in a lineup. */
  workspace_member_id: number;
  away: boolean;
  /** Their own team's Discord voice, when the lobby has one and the community a verified guild. */
  voice_url: string | null;
  /** Effective rank per role; `null` where no layer answers for it. */
  ranks: Record<string, number | null>;
  /** The lobby whose shown lineup seats them, or whose draft pool holds them while it drafts; `null` while waiting. */
  current_lobby: number | null;
  /**
   * How their newest recorded match here moved their rank; `null` when it did not. The two numbers are that match's
   * own: the host may have edited the rank since, so `ranks` says nothing about them.
   */
  last_rank_change: { role: string; before: number; after: number } | null;
  /** How far the whole finished mix moved their rank; `null` when it did not, or while it runs. Theirs alone to read. */
  evening_rank_change?: number | null;
};

/** What the caller may do, and the first reason they may not. */
type MixSelfPolicy = {
  can_join: boolean;
  can_leave: boolean;
  can_edit_roles: boolean;
  can_set_away: boolean;
  /** `null` exactly when `can_join`. */
  join_blocker: MixSelfBlocker | null;
  /** `null` exactly when `can_edit_roles`. */
  edit_blocker: MixSelfBlocker | null;
  /** `null` exactly when `can_set_away`. */
  away_blocker: MixSelfBlocker | null;
};

/**
 * The whole self surface of one mix in a single read (`GET …/me`).
 *
 * Kept apart from `CustomGame` on purpose: the mix board is public and its
 * detail is the same document for every viewer, while this answer is about the
 * caller -- their seat, their missing account links, their permission.
 */
export type MixSelfState = {
  custom_game_id: number;
  name: string;
  status: CustomGameStatus;
  self_signup: MixSelfSignup;
  self_role_edit: boolean;
  /** How many lobbies the mix runs; with one, `seat.current_lobby` says nothing. */
  lobby_count: number;
  seat: MixSelfSeat | null;
  /** Roles this player would play that no rank layer answers for. */
  unranked_roles: string[];
  policy: MixSelfPolicy;
};

/** One row of a whole-lineup participation write. */
export type CustomGameParticipationEntry = {
  workspace_member_id: number;
  participation: MixParticipation;
};

/** A pool member's fairness-rotation verdict for the next map, from `rotation`. */
type RotationStatus = "must_play" | "should_rest" | "neutral";

/** Why a verdict was given (`mix_rotation.RotationReason`), worded by the client
 *  under `mixes.rotation`; the counts it names are the fields beside it. */
export type RotationReason =
  | "pool_fits"
  | "pinned"
  | "no_history"
  | "owed_seat"
  | "default"
  | "played_streak"
  | "played_most";

/**
 * One roster row's rotation-fairness read, computed server-side from this
 * mix's own map history (see `mix_rotation.recommend_rotation`). Read-only --
 * a host acts on it through the same `participation` field.
 */
export type RotationRecommendation = {
  workspace_member_id: number;
  status: RotationStatus;
  reason: RotationReason;
  consecutive_sat: number;
  consecutive_played: number;
  games_played: number;
};

/** One role's slice of a member's mix record. Absent from `by_role` when that role never played. */
export type MixRoleTally = {
  games: number;
  wins: number;
  losses: number;
  draws: number;
};

/**
 * One workspace member's record across every mix this workspace has run,
 * counted from the permanent casual-match log -- one recorded seat is one
 * game, its outcome the scoreline of the team it sat in. A member who has
 * since left the roster keeps their rows: the id stays, `display_name` falls
 * to null.
 */
export type MixMemberStats = {
  workspace_member_id: number;
  display_name: string | null;
  /** A single-game read names the person in that game; an all-games read (discipline null) is canonical-based. */
  display: PersonDisplay;
  identity: PlayerIdentity | null;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  /** `wins / games` as a share, not a percentage; 0 when nothing was played. */
  win_rate: number;
  /** The run from the newest match: `+n` consecutive wins, `-n` losses, 0 after a draw. */
  streak: number;
  last_played_at: string | null;
  /** The global player behind the membership -- what joins one person's records across communities. `null` once the
   *  member can no longer be resolved. */
  player_id: number | null;
  /** The newest results, newest first, at most 10. */
  form: MixFormEntry[];
  /**
   * Only roles with games played -- a seat with no role counts in the totals and in no bucket. `null` across games:
   * role codes of different games are different roles.
   */
  by_role: Record<string, MixRoleTally> | null;
};

export type MixOutcome = "win" | "loss" | "draw";

/**
 * One recorded seat's result. `played_at` is when its match started; `recorded_at` is when its result landed -- the
 * order results read in (two lobbies' matches are recorded in any order). `match_id` breaks a tie.
 */
export type MixFormEntry = { outcome: MixOutcome; match_id: number; played_at: string; recorded_at: string };

/** One player's record in one game's mixes; "all communities" leaves hidden and unverified ones out for everybody. */
export type MixPlayerRecord = {
  games: number;
  wins: number;
  /** Their place in the rating; `null` below `min_games`. */
  place: number | null;
  /** How many players are in the rating. */
  ranked: number;
  min_games: number;
  /** The newest results, newest first, at most 5. */
  last: { outcome: MixOutcome; custom_game_id: number; mix_name: string; played_at: string }[];
};

/**
 * `since` echoes back the window the server parsed, so a reader can tell it from all time. `mixes` and `matches`
 * count the mixes and rounds with a recorded result inside that window.
 */
export type MixStatsResponse = {
  since: string | null;
  members: MixMemberStats[];
  mixes: number;
  matches: number;
};

export const customGameKeys = {
  /** What a mix edit can change, for a workspace: the prefix the realtime echo of every edit drops. */
  all: (workspaceId: number) => ["custom-games", workspaceId] as const,
  /** Every directory list of a workspace, whatever game it was filtered to; not a prefix of any one mix's reads. */
  lists: (workspaceId: number) => ["custom-games", workspaceId, "list"] as const,
  /** One directory read: a game (`null` = every game the workspace runs) and a filter page -- never served for another. */
  list: (workspaceId: number, discipline: string | null = null, filter: MixListFilter = {}) =>
    [
      "custom-games",
      workspaceId,
      "list",
      discipline ?? "all",
      filter.status ?? "all",
      filter.q ?? "",
      filter.limit ?? null,
      filter.before_id ?? null,
    ] as const,
  one: (workspaceId: number, gameId: number) => ["custom-games", workspaceId, gameId] as const,
  /** The directory's own copy of the mix on its stage: apart from `one`, so the mix's page never opens on an old one. */
  stage: (workspaceId: number, gameId: number) => ["custom-games", workspaceId, gameId, "stage"] as const,
  byId: (gameId: number, workspaceId: number | null) =>
    ["custom-game-entity", gameId, workspaceId] as const,
  /** One round's match imports (`matchId` = the round's encounter id). */
  matchImports: (gameId: number, matchId: number) => ["custom-game-match-imports", gameId, matchId] as const,
  matches: (workspaceId: number, gameId: number) => ["custom-games", workspaceId, gameId, "matches"] as const,
  /**
   * Every lobby's rotation queue for one mix — the prefix the per-lobby keys
   * hang off, so a write that moves the queue drops every lobby in one call.
   */
  rotationAll: (workspaceId: number, gameId: number) =>
    [...customGameKeys.one(workspaceId, gameId), "rotation"] as const,
  /** One lobby's queue: the candidates of lobby A are not the candidates of lobby B. */
  rotation: (workspaceId: number, gameId: number, lobbyIndex: number) =>
    ["custom-games", workspaceId, gameId, "rotation", lobbyIndex] as const,
  /**
   * The caller's own seat in one mix. Deliberately under `all`: the realtime
   * `workspace.pickup_mix` resource drops `customGameKeys.all(workspaceId)`
   * (`lib/realtime/resources.ts`), so another player's join refreshes this
   * read with no subscription of its own. Under the account too: the answer is private, and another one may sign in
   * while this one's is still cached.
   */
  me: (workspaceId: number, gameId: number, accountId: number | null) =>
    ["custom-games", workspaceId, gameId, "me", accountId] as const,
  /** The voices one mix may pick. NOT under `all`: the list comes from Discord, and no mix edit changes it. */
  voiceOptions: (workspaceId: number, gameId: number) =>
    ["custom-game-voice-options", workspaceId, gameId] as const,
  /**
   * Every read of a workspace's scoreboard. NOT under `all`: only a result recorded, undone or deleted with its mix
   * moves it. Whoever reads the open mixes drops it when `progressOf` (`lib/balancer/open-mixes.ts`) says one did; the
   * deletion of a finished mix is not in that list and comes as its own event (`usePickupMix`).
   */
  statsAll: (workspaceId: number) => ["custom-game-stats", workspaceId] as const,
  stats: (workspaceId: number, since: string | null, discipline?: string) =>
    [...customGameKeys.statsAll(workspaceId), since ?? "all", discipline ?? null] as const,
  /** Deliberately NOT under `all`: the mix's realtime echo drops that prefix on every change, and this read is cached upstream for minutes. */
  ingestStatus: (workspaceId: number, gameId: number) => ["custom-game-ingest-status", workspaceId, gameId] as const,
};

export const customGameService = {
  /** One page of the directory, newest first. `discipline` narrows it to one game; omitted lists every game. */
  list(
    workspaceId: number,
    discipline?: string | null,
    filter: MixListFilter = {},
    opts?: { signal?: AbortSignal },
  ): Promise<MixListPage> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games`, {
      skipWorkspace: true,
      // `apiFetch` drops undefined/null values, so an unset filter sends nothing.
      query: {
        discipline: discipline ?? undefined,
        status: filter.status,
        q: filter.q || undefined,
        limit: filter.limit,
        before_id: filter.before_id ?? undefined,
      },
      signal: opts?.signal,
    }).then((r) => r.json());
  },

  /**
   * Starts empty: the lineup is built explicitly from the workspace roster.
   * `cloneFromGameId` instead copies a previous mix's lineup and settings --
   * everyone lands in the pool, and no match history comes with it. `discipline` is required
   * (no game is implied); a clone keeps its source's game, so pass the source's own, and never its start time.
   */
  create(
    workspaceId: number,
    discipline: string,
    name: string,
    cloneFromGameId: number | null = null,
    startsAt: string | null = null
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games`, {
      skipWorkspace: true,
      method: "POST",
      body: {
        name,
        discipline,
        member_ids: [],
        ...(cloneFromGameId != null ? { clone_from_game_id: cloneFromGameId } : {}),
        ...(startsAt != null ? { starts_at: startsAt } : {}),
      },
    }).then((r) => r.json());
  },

  getById(gameId: number, workspaceId: number | null = null): Promise<CustomGame> {
    const query = workspaceId == null ? "" : `?workspace_id=${workspaceId}`;
    return apiFetch(`/api/v1/balancer/custom-games/${gameId}${query}`, { skipWorkspace: true }).then((r) => r.json());
  },

  updateRoster(workspaceId: number, gameId: number, memberIds: number[]): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/roster`, {
      skipWorkspace: true,
      method: "POST",
      body: { member_ids: memberIds },
    }).then((r) => r.json());
  },

  updatePlayer(
    workspaceId: number,
    gameId: number,
    workspaceMemberId: number,
    patch: CustomGamePlayerPatch,
  ): Promise<CustomGame> {
    return apiFetch(
      `/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/players/${workspaceMemberId}`,
      { skipWorkspace: true, method: "PUT", body: patch },
    ).then((r) => r.json());
  },

  /**
   * One request for a whole-lineup move (the rotation hint applies several rows
   * at once). Atomic server-side, so there is no half-applied verdict and no
   * race between per-row responses.
   */
  setParticipation(
    workspaceId: number,
    gameId: number,
    players: CustomGameParticipationEntry[],
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/players`, {
      skipWorkspace: true,
      method: "PUT",
      body: { players },
    }).then((r) => r.json());
  },

  /**
   * Re-runs the solver. `scope: "lobby"` balances that lobby alone, leaving
   * every other document, map and pager untouched, and its candidates exclude
   * whoever another lobby has seated or holds a pin on. `scope: "all"` splits
   * the whole pool into equally strong lobbies and solves each -- mixes running
   * more than one lobby only (422 `single_lobby` otherwise), and 422
   * `not_enough_players` when the pool cannot fill them all.
   */
  balance(
    workspaceId: number,
    gameId: number,
    request: { scope: "lobby"; lobbyIndex: number } | { scope: "all" },
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/balance`, {
      skipWorkspace: true,
      method: "POST",
      body:
        request.scope === "all"
          ? { scope: "all" }
          : { scope: "lobby", lobby_index: request.lobbyIndex },
    }).then((r) => r.json());
  },

  /**
   * Starts this lobby's match on the lineup it is showing (spec §5.1): an open encounter, the lineup frozen until
   * the result or a cancel. When the lobby has both team voices the server then splits its players into them.
   * With bans, `flipOpener` swaps who bans first. 409 `match_live` while a match is already on.
   */
  startMatch(workspaceId: number, gameId: number, lobbyIndex: number, flipOpener: boolean): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/match/start`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex, flip_opener: flipOpener },
    }).then((r) => r.json());
  },

  /** Throws this lobby's live match away: nothing is recorded, no rank moves, the lineup is ready again. */
  cancelMatch(workspaceId: number, gameId: number, lobbyIndex: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/match/cancel`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex },
    }).then((r) => r.json());
  },

  /**
   * Records the result of this lobby's live match into the permanent log -- repeatable, the mix stays open. The seats
   * and the map were fixed when it started. 409 `no_live_match` when nothing was started.
   */
  recordOutcome(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    outcome: CustomGameOutcome,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/outcome`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex, outcome },
    }).then((r) => r.json());
  },

  /** "Make captain": one seat of the lobby's shown option wears the crown. 409 `match_live` while live. */
  setCaptain(workspaceId: number, gameId: number, lobbyIndex: number, workspaceMemberId: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/captain`, {
      skipWorkspace: true,
      method: "PUT",
      body: { lobby_index: lobbyIndex, workspace_member_id: workspaceMemberId },
    }).then((r) => r.json());
  },

  /** Every match this mix has recorded, newest first. */
  listMatches(workspaceId: number, gameId: number): Promise<CustomGameMatch[]> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/matches`, { skipWorkspace: true }).then((r) => r.json());
  },

  /**
   * Takes the newest match back out of the log -- only the newest, so the
   * rollback never has to reason about what a later match did on top of it.
   * Ranks move back by the points that match itself applied
   * (`points_per_win_applied`), not by the mix's current setting. Players it
   * released from must-play stay in the pool: the seat they were owed was
   * spent, undoing the scoreline does not un-spend it.
   */
  undoMatch(workspaceId: number, gameId: number, matchId: number): Promise<CustomGame> {
    return apiFetch(
      `/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/matches/${matchId}`,
      { skipWorkspace: true, method: "DELETE" },
    ).then((r) => r.json());
  },

  /**
   * Who is owed the next seat in this lobby and who should rest, ranked from
   * the mix's own map history and split at the seat count a balance of THIS
   * lobby would fill right now. Read-only, feeds the lineup as a hint.
   */
  rotation(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
  ): Promise<RotationRecommendation[]> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/rotation`, {
      skipWorkspace: true,
      query: { lobby_index: lobbyIndex },
    }).then((r) => r.json());
  },

  /**
   * Every member's win/loss record across this workspace's mixes, read from
   * the permanent match log rather than from any one mix. `since` (ISO) counts
   * only matches recorded from then on; `null` counts all time.
   */
  stats(workspaceId: number, since: string | null = null, discipline?: string, opts?: { signal?: AbortSignal }): Promise<MixStatsResponse> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/stats`, {
      skipWorkspace: true,
      // `apiFetch` drops a null query value, so all time sends no `since` at all.
      query: { since, discipline },
      signal: opts?.signal,
    }).then((r) => r.json());
  },

  /** One player's mixes, for their profile (`playerId` is `players.user.id`). */
  playerRecord(playerId: number, discipline: string, scope?: StatsScope): Promise<MixPlayerRecord> {
    return apiFetch(`/api/v1/balancer/players/${playerId}/mixes`, {
      query: { discipline, ...scopeQuery(scope) },
      next: { revalidate: 300, tags: [`user:${playerId}`] },
    }).then((r) => r.json());
  },

  /** Ends the mix. Matches already recorded stay recorded; this only stops further writes. */
  close(workspaceId: number, gameId: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/close`, {
      skipWorkspace: true,
      method: "POST",
    }).then((r) => r.json());
  },

  /**
   * Permanently deletes the mix and every match it recorded. Workspace admin
   * only -- unlike `close` (a host-triggered status flip) this is irreversible.
   */
  hardDelete(workspaceId: number, gameId: number): Promise<void> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}`, {
      skipWorkspace: true,
      method: "DELETE",
    }).then(() => undefined);
  },

  /**
   * Patch semantics: an index left out of ``teamNames`` keeps its current
   * name; an empty string clears that team's override back to the computed
   * default (``Team N``).
   */
  setTeamNames(workspaceId: number, gameId: number, teamNames: Record<string, string>): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/team-names`, {
      skipWorkspace: true,
      method: "PUT",
      body: { team_names: teamNames },
    }).then((r) => r.json());
  },

  /**
   * What a win is worth from the next recorded result on: the host's number for this mix's game, 0..1000, `0` off.
   * The host alone -- 403 for a co-host.
   */
  setPointsPerWin(workspaceId: number, gameId: number, points: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/points-per-win`, {
      skipWorkspace: true,
      method: "PUT",
      body: { points_per_win: points },
    }).then((r) => r.json());
  },

  /**
   * Names the map this lobby's next match is played on, or clears it (`null`).
   * The roll itself happens client-side (`rollNextMap`); this stores the verdict
   * so co-hosts and viewers see the same map and `recordOutcome` stamps it.
   */
  setNextMap(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    mapId: number | null,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/next-map`, {
      skipWorkspace: true,
      method: "PUT",
      body: { lobby_index: lobbyIndex, map_id: mapId },
    }).then((r) => r.json());
  },

  /** Stores the in-game lobby's join code (trimmed, ≤ 64 chars), or clears it with `null` / a blank string. */
  setLobbyCode(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    lobbyCode: string | null,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/lobby-code`, {
      skipWorkspace: true,
      method: "PUT",
      body: { lobby_index: lobbyIndex, lobby_code: lobbyCode },
    }).then((r) => r.json());
  },

  /** The host's bot opens an in-game party for the lobby's live match and its code lands in `lobby_code`. */
  createBotLobby(
    workspaceId: number,
    gameId: number,
    body: { lobby_index: number; region: string },
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/bot-lobby`, {
      skipWorkspace: true,
      method: "POST",
      body,
    }).then((r) => r.json());
  },

  /** Who of the mix's roster uploads matches to the Deadlock API lately (`unsupported_ingest_status` elsewhere). */
  getIngestStatus(workspaceId: number, gameId: number, opts?: { signal?: AbortSignal }): Promise<MixIngestStatus> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/ingest-status`, {
      skipWorkspace: true,
      signal: opts?.signal,
    }).then((r) => r.json());
  },

  /**
   * Pages one lobby to one of the options its last balance produced. Not a local
   * view toggle: the index is stored on the lobby, so co-hosts and viewers move
   * with the host. 404s an index past the stored options; 409 `seat_conflict`
   * when the option would seat somebody another lobby has already seated.
   */
  setVariantIndex(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    variantIndex: number,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/variant`, {
      skipWorkspace: true,
      method: "PUT",
      body: { lobby_index: lobbyIndex, variant_index: variantIndex },
    }).then((r) => r.json());
  },

  /**
   * Hands primary ownership to another workspace member. Any current writer
   * -- the host or a co-host -- may call this; it 403s the caller's very
   * next write here unless they are also a co-host, and opens every write
   * (roster, balance, outcomes, settings) to the new host.
   */
  transferHost(workspaceId: number, gameId: number, newHostUserId: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/host`, {
      skipWorkspace: true,
      method: "PUT",
      body: { new_host_user_id: newHostUserId },
    }).then((r) => r.json());
  },

  /**
   * Grants another workspace member the same write access as the host --
   * roster, balance, outcomes, settings, even transferring the host on. Any
   * current writer (host or existing co-host) may extend the list.
   */
  addCoHost(workspaceId: number, gameId: number, coHostUserId: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/co-hosts`, {
      skipWorkspace: true,
      method: "POST",
      body: { co_host_user_id: coHostUserId },
    }).then((r) => r.json());
  },

  /** Revokes a co-host's write access, including a co-host removing themselves. */
  removeCoHost(workspaceId: number, gameId: number, coHostUserId: number): Promise<CustomGame> {
    return apiFetch(
      `/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/co-hosts/${coHostUserId}`,
      { skipWorkspace: true, method: "DELETE" },
    ).then((r) => r.json());
  },

  /**
   * Swap two seated players between the teams of ONE lobby, same role only -- a
   * same-role swap can never break a team's role quota, so it needs no
   * eligibility check beyond "both exist and share a role". `variantIndex` edits
   * whichever balance option that lobby is showing, not always the first.
   */
  swapSeats(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    variantIndex: number,
    firstUuid: string,
    secondUuid: string,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/teams/swap`, {
      skipWorkspace: true,
      method: "POST",
      body: {
        lobby_index: lobbyIndex,
        variant_index: variantIndex,
        first_uuid: firstUuid,
        second_uuid: secondUuid,
      },
    }).then((r) => r.json());
  },

  /**
   * Posts one lobby's current matchup -- teams and its next map -- to the mix's
   * Discord channel. Fire-and-forget: the response only says the message was
   * queued for the bot. `variantIndex` is whichever balance option that lobby is
   * showing. The picture is drawn server-side, and the server keeps the card in
   * step with later lineup changes on its own.
   */
  postToDiscord(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    variantIndex: number,
  ): Promise<{ status: "queued"; channel_id: string }> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/discord/post`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex, variant_index: variantIndex },
    }).then((r) => r.json());
  },

  /**
   * How many lobbies this mix runs (1..6). Raising it opens empty lobbies for
   * the new indexes; lowering it drops the rows past the new count (their
   * balances are lost, their recorded matches stay in the history) and clears
   * every `lobby_pin` onto them.
   */
  setLobbyCount(workspaceId: number, gameId: number, lobbyCount: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/lobbies`, {
      skipWorkspace: true,
      method: "PUT",
      body: { lobby_count: lobbyCount },
    }).then((r) => r.json());
  },

  rename(workspaceId: number, gameId: number, name: string): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/name`, {
      skipWorkspace: true,
      method: "PUT",
      body: { name },
    }).then((r) => r.json());
  },

  /** When the mix begins (ISO with a zone), or `null` for no set time. 422 for a time already past. */
  setStart(workspaceId: number, gameId: number, startsAt: string | null): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/start`, {
      skipWorkspace: true,
      method: "PUT",
      body: { starts_at: startsAt },
    }).then((r) => r.json());
  },

  /** The caller's own standing in this mix: seat, blockers, what they may do. */
  getMySeat(workspaceId: number, gameId: number): Promise<MixSelfState> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/me`, { skipWorkspace: true }).then((r) =>
      r.json(),
    );
  },

  /**
   * Signs the caller up. Idempotent: a caller already on the roster gets their
   * current state back rather than an error, so a second press never moves a
   * host's bench decision back into the pool.
   */
  joinMix(workspaceId: number, gameId: number): Promise<MixSelfState> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/me`, {
      skipWorkspace: true,
      method: "POST",
    }).then((r) => r.json());
  },

  /** Takes the caller out of the lineup. Allowed with no linked accounts at all. */
  leaveMix(workspaceId: number, gameId: number): Promise<MixSelfState> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/me`, {
      skipWorkspace: true,
      method: "DELETE",
    }).then((r) => r.json());
  },

  /**
   * The two fields a player owns on their own row. Same patch semantics as the
   * host's `updatePlayer` -- an omitted key is untouched, `roles: null` is the
   * `all_ranked` mode -- against a narrower server-side allow-list: anything
   * else (participation, ranks) is a 422.
   */
  updateMySeat(
    workspaceId: number,
    gameId: number,
    patch: { roles?: RoleRef[] | null; is_flex?: boolean },
  ): Promise<MixSelfState> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/me`, {
      skipWorkspace: true,
      method: "PATCH",
      body: patch,
    }).then((r) => r.json());
  },

  /** The caller's own away switch (spec §7.4): `true` steps away, `false` comes back. Answers with their seat. */
  setMyAway(workspaceId: number, gameId: number, away: boolean): Promise<MixSelfState> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/me/away`, {
      skipWorkspace: true,
      method: "PUT",
      body: { away },
    }).then((r) => r.json());
  },

  /** The host's two switches: who may sign up, and whether they may edit roles. */
  setSelfService(
    workspaceId: number,
    gameId: number,
    patch: { self_signup?: MixSelfSignup; self_role_edit?: boolean },
  ): Promise<CustomGame> {
    return apiFetch(
      `/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/self-service`,
      { skipWorkspace: true, method: "PUT", body: patch },
    ).then((r) => r.json());
  },

  /**
   * The mix's hero room: its ban preset (one of its own game's, or null) and, when given, Fearless, the clocks (null =
   * the preset's own) and who picks; an omitted one stays as it is, and all apply from the next Start. 422 for another
   * preset code.
   */
  setBanPreset(
    workspaceId: number,
    gameId: number,
    patch: HeroRoomPatch,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/ban-preset`, {
      skipWorkspace: true,
      method: "PUT",
      body: patch,
    }).then((r) => r.json());
  },

  /** The mix's team formation and draft pick clock; both apply from the next formation. */
  setDraftSettings(
    workspaceId: number,
    gameId: number,
    settings: { team_formation: MixTeamFormation; draft_pick_seconds: number },
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/draft-settings`, {
      skipWorkspace: true,
      method: "PUT",
      body: settings,
    }).then((r) => r.json());
  },

  /** Draft: the lobby re-formed as a captain draft over its seated set (spec §9.2). 409 `match_live`. */
  seedDraft(workspaceId: number, gameId: number, lobbyIndex: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/draft`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex },
    }).then((r) => r.json());
  },

  /** Split pool: one draft per lobby over the seated set split by strength. */
  splitPool(workspaceId: number, gameId: number): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/draft/split`, {
      skipWorkspace: true,
      method: "POST",
    }).then((r) => r.json());
  },

  /** A draft team's new captain (a draft player id): any pool player before the start, a teammate during it. */
  replaceDraftCaptain(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    teamId: number,
    playerId: number,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/draft/captain`, {
      skipWorkspace: true,
      method: "PUT",
      body: { lobby_index: lobbyIndex, team_id: teamId, player_id: playerId },
    }).then((r) => r.json());
  },

  /** A waiting player added to a lobby's draft short of a role, before the start too. */
  addDraftPlayer(
    workspaceId: number,
    gameId: number,
    lobbyIndex: number,
    workspaceMemberId: number,
  ): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/draft/players`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex, workspace_member_id: workspaceMemberId },
    }).then((r) => r.json());
  },

  /**
   * Opens signup in the requested mode and queues the signup card for the
   * workspace's mix channel. Fire-and-forget like `postToDiscord`: the response
   * only says the message reached the bot's queue.
   */
  postSignup(
    workspaceId: number,
    gameId: number,
    selfSignup: "pool" | "benched",
  ): Promise<{ status: "queued"; channel_id: string }> {
    return apiFetch(
      `/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/discord/signup`,
      { skipWorkspace: true, method: "POST", body: { self_signup: selfSignup } },
    ).then((r) => r.json());
  },

  /** Queues the finished mix's results for the mix channel. A post already standing there is replaced. */
  postSummary(workspaceId: number, gameId: number): Promise<{ status: "queued"; channel_id: string }> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/discord/summary`, {
      skipWorkspace: true,
      method: "POST",
    }).then((r) => r.json());
  },

  /**
   * Removes one of the mix's Discord posts. The row flips to `deleting` and
   * the bot deletes the message asynchronously; the updated mix comes back.
   */
  deleteDiscordPost(workspaceId: number, gameId: number, postId: number): Promise<CustomGame> {
    return apiFetch(
      `/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/discord/posts/${postId}`,
      { skipWorkspace: true, method: "DELETE" },
    ).then((r) => r.json());
  },

  /** The voices this mix may pick, straight from the workspace's category. */
  voiceOptions(workspaceId: number, gameId: number): Promise<MixVoiceOptions> {
    return apiFetch(
      `/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/voice/options`,
      { skipWorkspace: true },
    ).then((r) => r.json());
  },

  /** Replaces the mix's whole voice setup -- general voice and every lobby's two. */
  setVoiceChannels(workspaceId: number, gameId: number, patch: MixVoicePatch): Promise<CustomGame> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/voice`, {
      skipWorkspace: true,
      method: "PUT",
      body: patch,
    }).then((r) => r.json());
  },

  /**
   * Moves one lobby's seated players into their team voices, or every lobby's
   * when `lobbyIndex` is `null`. The report says what became of each of them.
   */
  voiceMove(workspaceId: number, gameId: number, lobbyIndex: number | null): Promise<MixVoiceReport> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/voice/move`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex },
    }).then((r) => r.json());
  },

  /** The other direction: everyone in the team voices goes back to the general one. */
  voiceReturn(workspaceId: number, gameId: number, lobbyIndex: number | null): Promise<MixVoiceReport> {
    return apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/custom-games/${gameId}/voice/return`, {
      skipWorkspace: true,
      method: "POST",
      body: { lobby_index: lobbyIndex },
    }).then((r) => r.json());
  },

  /** One round's match imports, newest first, warnings filled; the host (or a `log.create` holder) is the organizer. */
  listMatchImports(gameId: number, matchId: number): Promise<MatchImport[]> {
    return apiFetch(`/api/v1/custom-games/${gameId}/matches/${matchId}/match-import`).then((r) => r.json());
  },

  /** Files the game's own match id under a recorded round: only its statistics are imported, never its result. */
  importMatch(gameId: number, matchId: number, externalId: string): Promise<MatchImport> {
    return apiFetch(`/api/v1/custom-games/${gameId}/matches/${matchId}/match-import`, {
      method: "POST",
      body: { external_id: externalId } satisfies MatchImportInput,
    }).then((r) => r.json());
  },

  /** Looks the round's match up by its players again: a fresh 24 h search, filed as the round's import if found. */
  async searchMatch(gameId: number, matchId: number): Promise<void> {
    await apiFetch(`/api/v1/custom-games/${gameId}/matches/${matchId}/match-search`, { method: "POST" });
  },
};
