import type { RoleRef } from "@/lib/roster/role-ref";
import type { SlotCode } from "@/lib/roster/shape";
import type { Statistics as BalancerStatistics } from "@/types/balancer.types";
import type { Answers, FormField, FormSchema } from "@/types/forms.types";
import type { PlayerIdentity } from "@/types/identity.types";
import type {
  Admission,
  StatusKind,
  StatusMeta,
  StatusScope,
  SubroleCatalog,
  SubscriptionOutcome,
  SubscriptionRequirement,
  TournamentHistoryEntry,
} from "@/types/registration.types";
import type { TournamentStatus } from "@/types/tournament.types";

/** A role code of the owner game's rated dimension (`tank`, `top`, …): the game's own vocabulary, never a fixed list. */
export type BalancerRoleCode = string;
/**
 * A roster bucket key: a role code of the owner game, or the open slot `flex`. Always the lower-case slot code the
 * solver speaks; a payload saved before that (`Tank`, `Flex`) is re-keyed when it is loaded.
 */
export type BalancerRosterKey = SlotCode;
export type BalancerRoleSubtype = string;
/** Layers a registration role's rank can resolve from, strongest first. */
type RegistrationRankSource = "registration" | "workspace" | "native" | "none";


/**
 * The balancer tool's per-registration player record, synthesized client-side from an `AdminRegistration`.
 * `identity` is the registration's primary handle for the owner game's identity provider in its display form (the
 * registration's own name when it carries none); `identity_key` is that handle as it is MATCHED (provider-normalized);
 * `additional_handles` are the extra accounts of the same provider, primary excluded.
 */
export interface BalancerPlayerRecord {
  id: number;
  tournament_id: number;
  application_id: number;
  identity: string;
  identity_key: string;
  additional_handles: string[];
  user_id: number | null;
  role_entries_json: BalancerPlayerRoleEntry[];
  is_flex: boolean;
  is_in_pool: boolean;
  /** True when the registration's current custom status has excludes_from_ready set -- blocks the "ready" lane regardless of role-rank completeness. */
  ready_blocked: boolean;
  admin_notes: string | null;
}

export interface BalancerPlayerRoleEntry {
  role: BalancerRoleCode;
  subtype: BalancerRoleSubtype | null;
  priority: number;
  division_number: number | null;
  rank_value: number | null;
  /** "In play" — see `AdminRegistrationRole.is_active`. Read-only, never edited. */
  is_active: boolean;
  /** The organizer's checkbox. This is what a role toggle binds to. */
  is_declared_active: boolean;
  ow_rank_value: number | null;
  rank_source?: RegistrationRankSource;
}

/** Synthesized from an `AdminRegistration` like {@link BalancerPlayerRecord}; the identity fields mean the same. */
export interface BalancerApplication {
  id: number;
  tournament_id: number;
  tournament_sheet_id: number;
  identity: string;
  identity_key: string;
  additional_handles: string[];
  twitch_nick: string | null;
  discord_nick: string | null;
  stream_pov: boolean;
  last_tournament_text: string | null;
  primary_role: string | null;
  additional_roles_json: string[];
  notes: string | null;
  submitted_at: string | null;
  synced_at: string;
  is_active: boolean;
  player: BalancerPlayerRecord | null;
}

export interface InternalBalancePlayer {
  uuid: string;
  name: string;
  assigned_rating: number;
  role_discomfort?: number;
  is_captain?: boolean;
  is_flex?: boolean;
  role_preferences: string[];
  sub_role?: BalancerRoleSubtype | null;
  all_ratings?: Record<string, number>;
  /** Stable per-role discomfort snapshot from the solver (immune to UI reordering). */
  all_discomforts?: Record<string, number>;
}

export interface InternalBalanceTeam {
  id: number;
  name: string;
  average_mmr: number;
  rating_variance?: number | null;
  total_discomfort?: number | null;
  max_discomfort?: number | null;
  format_violations?: string[];
  format_advisories?: string[];
  roster: Record<BalancerRosterKey, InternalBalancePlayer[]>;
}

export interface InternalBalancePayload {
  teams: InternalBalanceTeam[];
  statistics?: Partial<BalancerStatistics>;
  benched_players?: InternalBalancePlayer[];
}

interface SavedBalancerTeam {
  id: number;
  balance_id: number;
  exported_team_id: number | null;
  name: string;
  balancer_name: string;
  captain_identity: PlayerIdentity | null;
  avg_sr: number;
  total_sr: number;
  roster_json: Record<string, unknown>;
  sort_order: number;
}

export interface SavedBalance {
  id: number;
  tournament_id: number;
  config_json: Record<string, unknown> | null;
  result_json: InternalBalancePayload;
  saved_by: number | null;
  saved_at: string;
  exported_at: string | null;
  export_status: string | null;
  export_error: string | null;
  teams: SavedBalancerTeam[];
}

export interface BalanceExportResponse {
  success: boolean;
  removed_teams: number;
  imported_teams: number;
  balance_id: number;
  advisories: string[];
}

/** Rank-only re-export (balance or draft): nothing was created or removed. */
export interface RanksExportResponse {
  success: boolean;
  updated_players: number;
}

export interface BalancerTournamentConfig {
  id: number;
  tournament_id: number;
  workspace_id: number;
  config_json: Record<string, unknown>;
  updated_by: number | null;
  updated_at: string | null;
}

export interface BalancerTournamentConfigUpsertInput {
  config_json?: Record<string, unknown> | null;
}

/** Response of `GET /api/v1/balancer/tournaments/{id}/summary` (D29 tool-context resolver). */
export interface BalancerTournamentSummary {
  id: number;
  name: string;
  status: TournamentStatus;
  workspace_id: number;
}

/**
 * `xv-1` is the solver's own input contract (a file in this shape uploads
 * straight into a balance job); `owt-1` is our snapshot — the same player nodes
 * plus an `owt` block on each, and the roster shape the export was taken under.
 */
export type BalancerPlayerExportFormat = "xv-1" | "owt-1";

export interface BalancerPlayerExportResponse {
  format: string;
  players: Record<string, unknown>;
  generated_at?: string | null;
  source?: {
    tournament_id: number;
    tournament_name?: string | null;
    workspace_id?: number | null;
    player_key: string;
    scope: string;
    division_grid_version_id?: number | null;
  } | null;
  roster?: {
    slots: Record<string, number>;
    team_size: number;
    flex_slots: number;
    flex_role_mode: string;
  } | null;
}

type RegistrationRankAutofillPlayerStatus =
  | "will_update"
  | "applied"
  | "skipped"
  | "unchanged";

type RegistrationRankAutofillRoleAction =
  | "set"
  | "overwrite"
  | "keep_existing"
  | "unverified"
  | "missing_rank"
  | "blocked";

type RegistrationRankAutofillUsedSource =
  | "division_history"
  | "ow"
  | "analytics";

/** Individual source of a rank-autofill stage chain. */
export type RankAutofillSourceKey = "ow" | "division_history" | "analytics";

/**
 * The number the OW stage offers: the weekly `composite`, the `current` (latest ranked) rank, or
 * the week's `peak` — the highest rank a poll saw, so a lower bound on the real one.
 */
export type RankAutofillOwValue = "composite" | "current" | "peak";

/**
 * Priority chains for rank autofill:
 *  - ow_first: OW (weekly composite) -> balancer (division history) -> analytics (past tournaments)
 *  - balancer_first: balancer -> analytics -> OW
 * Legacy presets; superseded by an explicit `stages` chain when one is supplied.
 */
type RegistrationRankAutofillMode = "ow_first" | "balancer_first";

/** One source in the autofill priority chain (order = list position). */
export interface RegistrationRankAutofillStage {
  source: RankAutofillSourceKey;
  enabled: boolean;
  /** Recency window for division_history / analytics, in tournaments (null = no limit). */
  lookback_tournaments?: number | null;
  /** Recency window for the OW source, in days (null = default 7-day window). */
  lookback_days?: number | null;
  /** Which OW number the OW stage offers (default `composite`). */
  ow_value?: RankAutofillOwValue;
}

/** One rank the organizer put on one declared role. */
export interface RegistrationTypedRank {
  registration_id: number;
  role: RoleRef;
  rank_value: number;
  /** The saved rank the organizer saw; another one there now refuses the whole request (409 `ranks_changed`). */
  expected_rank_value: number | null;
}

export interface RegistrationRankAutofillRequest {
  registration_ids?: number[] | null;
  /**
   * Apply only: exactly these ranks are written and the chain fills nothing; `registration_ids` then names who else
   * may join the balancer as they are.
   */
  ranks?: RegistrationTypedRank[] | null;
  overwrite_existing?: boolean;
  add_to_balancer?: boolean;
  /** Apply found role ranks even when other active roles have no parsed rank. */
  allow_partial?: boolean;
  /** Legacy preset; only used when `stages` is not supplied. */
  mode?: RegistrationRankAutofillMode;
  /** Explicit ordered priority chain; supersedes `mode` when non-empty. */
  stages?: RegistrationRankAutofillStage[];
}

export interface RegistrationRankAutofillRole {
  role: RoleRef;
  current_rank_value: number | null;
  parsed_rank_value: number | null;
  action: RegistrationRankAutofillRoleAction;
  reason: string | null;
  platform: string | null;
  division: string | null;
  tier: number | null;
  season: number | null;
  captured_at: string | null;
  source: "analytics" | "balancer";
  division_history_rank_value: number | null;
  ow_rank_value: number | null;
  ow_current_rank_value: number | null;
  ow_peak_rank_value: number | null;
  analytics_rank_value: number | null;
  used_source: RegistrationRankAutofillUsedSource | null;
  /** Suggestions beside the chain's pick, on the tournament's grid: the native rank now, its best of the last 120 days. */
  native_rank_value?: number | null;
  best_rank_value?: number | null;
  /** The rank in the player's last earlier tournament of this game, and that tournament's name. */
  previous_rank_value?: number | null;
  previous_tournament_name?: string | null;
  /** The balancer already counts this role as ranked, by its own rank or an inherited one. */
  is_ranked?: boolean;
}

export interface RegistrationRankAutofillPlayer {
  registration_id: number;
  display_name: string | null;
  identity: PlayerIdentity | null;
  status: RegistrationRankAutofillPlayerStatus;
  reason: string | null;
  will_add_to_balancer: boolean;
  balancer_reason: string | null;
  /** Approved and outside the pool: it joins once it is ready by `pool_rule`. */
  can_join_balancer?: boolean;
  /** Ready takes a rank above zero on every listed role, on any of them, or nothing more. */
  pool_rule?: "every_role" | "any_role" | "ready";
  /** Some active roles were filled but others had no parsed rank (allow_partial). */
  partial?: boolean;
  roles: RegistrationRankAutofillRole[];
}

export interface RegistrationRankAutofillResponse {
  total_registrations: number;
  updatable_registrations: number;
  applied_registrations: number;
  skipped_registrations: number;
  unchanged_registrations: number;
  /** Registrations with >=1 active role whose current rank no enabled source could corroborate. */
  unverified_registrations: number;
  role_updates: number;
  overwrite_existing: boolean;
  add_to_balancer: boolean;
  balancer_additions: number;
  players: RegistrationRankAutofillPlayer[];
  /** The OW number this run offered; null when the OW stage is off. */
  ow_value: RankAutofillOwValue | null;
}

export interface BalancerRegistrationRankHistoryEntry {
  tournament_id: number;
  tournament_name: string | null;
  role: RoleRef;
  rank_value: number;
}

export interface BalancerPlayerUpdateInput {
  role_entries_json?: BalancerPlayerRoleEntry[] | null;
  is_in_pool?: boolean | null;
  is_flex?: boolean | null;
  admin_notes?: string | null;
  registration_status?: string | null;
  registration_balancer_status?: string | null;
  pin?: boolean;
  clear_pin?: boolean;
}

export interface BalanceSaveInput {
  config_json?: Record<string, unknown> | null;
  result_json: InternalBalancePayload;
}

// ---------------------------------------------------------------------------
// Registration (admin)
// ---------------------------------------------------------------------------

export interface AdminRegistrationForm {
  id: number;
  tournament_id: number;
  workspace_id: number;
  require_open_profile?: boolean;
  open_profile_scope?: "main" | "all";
  show_ranks?: boolean;
  /** Collapses the public participants list to a count + role distribution.
   *  Enforced server-side; the organizer's own roster is this admin table. */
  hide_registrations?: boolean;
  /** Server-resolved from the workspace requirement and read-only: the rule now
   *  lives on the workspace, so the upsert below deliberately has no counterpart.
   *  Still returned because the check-in dialog renders the composed rule. */
  subscription_requirement_json?: SubscriptionRequirement;
  form_schema: FormSchema;
  /** The version `form_schema` was read from; echoed back by every write. */
  version_id: number;
  version_number: number;
  /** How many registrations are still filed against an older version. Null on
   *  a public read; the admin form page renders it as a badge. */
  stale_registrations?: number | null;
  subrole_catalog?: SubroleCatalog;
}

export interface AdminRegistrationFormUpsert {
  // The intake settings live in the registration node's config, so the form carries none of them. The server ignores
  // them if a stale client still sends them.
  require_open_profile?: boolean;
  open_profile_scope?: "main" | "all";
  show_ranks?: boolean;
  hide_registrations?: boolean;
  form_schema: FormSchema;
}

export interface AdminRegistrationRole {
  role: RoleRef;
  is_primary: boolean;
  priority: number;
  /**
   * Resolved by the roster engine, never the raw registration column: `null`
   * for a role it could not rate (with `rank_source: "none"`).
   */
  rank_value: number | null;
  /**
   * "In play", NOT "the organizer's checkbox": the role is declared active AND
   * the resolver found a rank for it. This is the ONE playability predicate —
   * anything asking "can this role be fielded" reads it and nothing else.
   * Never bind an editable toggle to it: an unrated role would flip its own
   * checkbox off. Use `is_declared_active` for that.
   */
  is_active: boolean;
  /** The raw `registration_role.is_active` column — what the organizer ticked. */
  is_declared_active: boolean;
  /** Ordered character slugs (the native spelling; the persisted form answer keeps `top_heroes`). */
  top_characters?: string[] | null;
  /** Latest OW2 rank for this role, normalised to the workspace grid (from the backend). */
  ow_rank_value?: number | null;
  rank_source?: RegistrationRankSource;
}

/**
 * Role rows as SENT. `is_active` here writes the RAW declared column, which is
 * why the resolved read-only fields are absent: echoing `is_declared_active`,
 * `rank_source` or `ow_rank_value` back would be the client asserting the
 * resolver's own output as input.
 */
export type AdminRegistrationRoleInput = Omit<
  AdminRegistrationRole,
  "is_declared_active" | "rank_source" | "ow_rank_value"
>;

export type BalancerStatus = string;

export interface BalancerCustomStatus {
  id: number;
  workspace_id: number | null;
  scope: StatusScope;
  slug: string;
  kind: StatusKind;
  is_override: boolean;
  can_delete: boolean;
  can_reset: boolean;
  icon_slug: string | null;
  icon_color: string | null;
  name: string;
  description: string | null;
  /** Only meaningful for scope === "balancer": whether a registration holding this status counts as part of the balancer pool. */
  excludes_from_balancer: boolean;
  /** Only meaningful for scope === "balancer": whether a registration holding this status is blocked from counting as "ready", independent of excludes_from_balancer. */
  excludes_from_ready: boolean;
  created_at: string;
  updated_at: string | null;
}

export interface BalancerCustomStatusCreateInput {
  scope: StatusScope;
  icon_slug?: string | null;
  icon_color?: string | null;
  name: string;
  description?: string | null;
  excludes_from_balancer?: boolean;
  excludes_from_ready?: boolean;
}

export interface BalancerCustomStatusUpdateInput {
  icon_slug?: string | null;
  icon_color?: string | null;
  name?: string | null;
  description?: string | null;
  excludes_from_balancer?: boolean | null;
  excludes_from_ready?: boolean | null;
}

export interface AdminRegistration {
  id: number;
  /** This row is the profile's entry at `registration_node_id`; admission, check-in and review live on the entry. */
  entry_id: number;
  registration_node_id: number;
  tournament_id: number;
  workspace_id: number;
  user_id: number | null;
  /** The workspace member it is anchored on; `null` keeps it out of the balance job and the draft pool. */
  workspace_member_id: number | null;
  display_name: string | null;
  /** The registration's public identity: the primary handle of its first game
   *  identity (the BattleTag, today). */
  primary_handle: string | null;
  source: "manual" | "google_sheets";
  source_record_key: string | null;
  /**
   * Every answer this registration carries, flat and UNFILTERED: the admin
   * table IS the organizer context, so `organizer_notes` and organizers-only
   * questions are part of it. The BattleTags live here too, under
   * `identity_battlenet` (primary first, smurfs after); only `roles` stays
   * beside it, because those are rows and not JSON.
   */
  answers: Answers;
  /** The schema version the answers were written against, and whether the form
   *  has moved on since (the stale badge in the admin table). */
  form_version_id: number | null;
  form_version_stale: boolean;
  /**
   * The roster engine's max rank across this registration's PLAYABLE roles,
   * `null` when none is playable. Read this instead of maxing `roles` client-
   * side: with `is_active` meaning playability, the two are the same number by
   * construction, and only one of them can drift.
   */
  best_rank: number | null;
  roles: AdminRegistrationRole[];
  admin_notes: string | null;
  is_flex: boolean;
  status: string;
  status_meta: StatusMeta;
  balancer_status: BalancerStatus;
  balancer_status_meta: StatusMeta;
  /** Reason note for the current status, populated when balancer_status === "excluded".
   *  Whether the registration is actually excluded is read from
   *  balancer_status_meta.excludes_from_balancer, not a separate flag. */
  exclude_reason: string | null;
  /** Why the entry is `insufficient_data` or `rejected`; the player reads it too. */
  status_reason?: string | null;
  checked_in: boolean;
  checked_in_at: string | null;
  checked_in_by_username: string | null;
  deleted_at: string | null;
  submitted_at: string | null;
  /** Signed up after the registration window closed (late sign-ups allowed). */
  submitted_late: boolean;
  reviewed_at: string | null;
  reviewed_by_username: string | null;
  balancer_profile_overridden_at: string | null;
  /** Admission signals: sent by the registrations LIST read only, and only when
   *  the tournament's form requires them. Mutation responses omit them. */
  profiles_open?: boolean | null;
  subscription_outcome?: SubscriptionOutcome | null;
  /** The composed admission answer, identical in shape and content to the one
   *  the public participants read sends for the same registration. Required for
   *  the same reason as there: an optional field would put a defaulting branch
   *  back into every consumer. */
  admission: Admission;
  /** Past tournaments in this workspace, sent by the LIST read only (mutation responses carry none), grids
   *  rehydrated by `listRegistrations`: capped to the most recent few, `tournament_history_count` is the true total. */
  tournament_history?: TournamentHistoryEntry[];
  tournament_history_count?: number;
}

export interface AdminRegistrationCreateInput {
  display_name?: string | null;
  admin_notes?: string | null;
  /** The same flat document the public form submits, validated against the
   *  form's current schema with requirements OFF: an organizer enters what they
   *  know. The identities, the BattleTag included, are answers like any other. */
  answers?: Answers;
  status?: string | null;
  balancer_status?: string | null;
  /** Admin role rows carry ranks and activity, which `answers.roles` cannot —
   *  so when both are sent, THIS wins. */
  roles?: AdminRegistrationRoleInput[];
  /** Site account to anchor this registration on (its player). */
  auth_user_id?: number | null;
}

export interface AdminRegistrationUpdateInput {
  display_name?: string | null;
  admin_notes?: string | null;
  /** Partial: only the keys present are validated and written. A key present
   *  and BLANK clears its answer, which is how the editor empties a question. */
  answers?: Answers;
  status?: string | null;
  /** `ready`/`incomplete` add an approved registration to the pool; which of the two
   *  it lands on is computed from role ranks, not taken from this value. */
  balancer_status?: string | null;
  /** Wins over `answers.roles` when both are sent. */
  roles?: AdminRegistrationRoleInput[] | null;
  /** When set, (re)anchor the registration on this site account's player. */
  auth_user_id?: number | null;
  /** Only meaningful together with balancer_status === "excluded". */
  exclude_reason?: string | null;
  /** What the player is told about `insufficient_data` or `rejected`; "" clears it, another status ignores it. */
  status_reason?: string;
  pin?: boolean;
  clear_pin?: boolean;
}

export interface AdminGoogleSheetFeed {
  id: number;
  tournament_id: number;
  /** The registration node the feed's rows are written into. */
  registration_node_id: number;
  source_url: string;
  sheet_id: string;
  gid: string | null;
  title: string | null;
  header_row_json: string[] | null;
  mapping_config_json: Record<string, unknown> | null;
  value_mapping_json: Record<string, unknown> | null;
  auto_sync_enabled: boolean;
  auto_sync_interval_seconds: number;
  last_synced_at: string | null;
  last_sync_status: string | null;
  last_error: string | null;
}

export interface AdminGoogleSheetFeedUpsertInput {
  registration_node_id: number;
  source_url: string;
  title?: string | null;
  auto_sync_enabled?: boolean;
  auto_sync_interval_seconds?: number;
  mapping_config_json?: Record<string, unknown> | null;
  value_mapping_json?: Record<string, unknown> | null;
}

interface AdminGoogleSheetSyncError {
  target: string | null;
  column: string | null;
  message: string;
  row_index?: number | null;
}

export interface AdminGoogleSheetFeedSyncResponse {
  created: number;
  updated: number;
  withdrawn: number;
  total: number;
  skipped: number;
  errors: AdminGoogleSheetSyncError[];
  feed: AdminGoogleSheetFeed;
}

export interface WorkspaceBalancerConfig {
  id: number;
  workspace_id: number;
  rank_delta_threshold: number | null;
  rank_delta_hide_from_pool: boolean;
  /** Discord channel this workspace's mixes post to, as a snowflake string. */
  mix_discord_channel_id: string | null;
  /** Game code to its own mix channel; a game without a key posts to `mix_discord_channel_id`. */
  mix_discord_channels: Record<string, string>;
  /** Discord category whose voice channels mixes move players between. */
  mix_voice_category_id: string | null;
  /** Voices of that category players wait in and are returned to; every other voice is a team voice. */
  mix_general_voice_channel_ids: string[];
  updated_by: number | null;
}

export interface WorkspaceBalancerConfigUpsert {
  rank_delta_threshold: number | null;
  rank_delta_hide_from_pool: boolean;
  mix_discord_channel_id: string | null;
  /** The whole map; omitted, the server keeps the stored one. */
  mix_discord_channels?: Record<string, string>;
  mix_voice_category_id: string | null;
  mix_general_voice_channel_ids: string[];
}

/** The ranker's knobs, per workspace: the open-rating scale and how hard the hidden rating pulls. */
export interface WorkspaceRankerUpsert {
  rating_min: number;
  rating_max: number;
  rating_avg: number;
  /** How strongly a rating is pulled back toward the average. */
  gravity: number;
  gate_steepness: number;
  /** Starting uncertainty of a hidden rating. */
  sigma_init: number;
  /** `corrected` tracks the hidden rating faster; `reference` is the original spec. */
  variant: "reference" | "corrected";
}

export interface WorkspaceRankerRead extends WorkspaceRankerUpsert {
  workspace_id: number;
  /** How many hidden ratings the workspace currently holds. */
  hidden_ratings: number;
}

export interface WorkspaceRankerRebuildResponse {
  matches: number;
  hidden_ratings: number;
}

export interface AdminGoogleSheetMappingSuggestInput {
  source_url?: string | null;
}

export interface AdminGoogleSheetMappingSuggestResponse {
  headers: string[];
  mapping_config_json: Record<string, unknown>;
}

export interface AdminGoogleSheetMappingPreviewInput {
  source_url?: string | null;
  mapping_config_json?: Record<string, unknown> | null;
  value_mapping_json?: Record<string, unknown> | null;
}

export interface AdminGoogleSheetMappingPreviewResponse {
  headers: string[];
  sample_raw_row: Record<string, string>;
  parsed_fields: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Google Sheets mapping — catalog + multi-row preview (v2)
// ---------------------------------------------------------------------------

/** A single target the mapper can populate from the sheet. */
export type MappingTargetGroup = "identity" | "profile" | "roles" | "custom_fields";

export interface MappingTargetDef {
  key: string;
  label: string;
  group: MappingTargetGroup;
  accepted_parsers: string[];
  default_parser: string;
  default_mode: string;
  default_is_list: boolean;
  multi_column: boolean;
  required: boolean;
}

type MappingParserCardinality = "single" | "multi";

export interface MappingParserDef {
  parser: string;
  label: string;
  cardinality: MappingParserCardinality;
  produces: string;
}

export type MappingValueCategoryName = "booleans" | "roles" | "subroles" | "role_subroles" | "divisions";

export interface MappingValueCategory {
  category: MappingValueCategoryName;
  entries: Record<string, unknown>;
}

export interface MappingCatalog {
  targets: MappingTargetDef[];
  parsers: MappingParserDef[];
  value_categories: MappingValueCategory[];
  /** The schema's non-builtin questions; each is a bindable mapping target.
   *  Serialized straight from `FormField`, so `kind` — never a legacy `type`. */
  custom_fields: FormField[];
  header_keys: string[];
  subrole_catalog?: SubroleCatalog;
}

/** A per-target validation error returned by PUT (422) / preview / sync. */
export interface MappingFieldError {
  target: string | null;
  column: string | null;
  message: string;
  code?: string;
}

export type MappingPreviewDisposition = "create" | "update" | "skip";

export interface MappingPreviewRow {
  row_index: number;
  sample_raw_row: Record<string, string>;
  parsed_fields: Record<string, unknown>;
  errors: MappingFieldError[];
  warnings: MappingFieldError[];
  disposition: MappingPreviewDisposition;
}

export interface MappingPreviewResponseV2 {
  headers: string[];
  header_keys: string[];
  rows: MappingPreviewRow[];
  create_count: number;
  update_count: number;
  skip_count: number;
  /** Back-compat single-row fields (preview row 0). */
  sample_raw_row: Record<string, string>;
  parsed_fields: Record<string, unknown>;
}

export interface AdminGoogleSheetMappingPreviewInputV2 extends AdminGoogleSheetMappingPreviewInput {
  sample_rows?: number;
}

/** Body returned by PUT `.../sheet` when the mapping is invalid (HTTP 422). */
export interface AdminGoogleSheetMappingValidationError {
  message: string;
  errors: MappingFieldError[];
}

// ---------------------------------------------------------------------------
// Local mapper UI state (not sent verbatim; serialized at save/preview)
// ---------------------------------------------------------------------------

export type MappingTargetMode = "columns" | "constant" | "disabled" | "auto";

export interface MappingTargetState {
  mode: MappingTargetMode;
  columns: string[];
  value?: string;
  parser?: string;
  is_list?: boolean;
}

export interface ValueMapRow {
  /** Stable client id so rows survive key edits without remounting inputs. */
  id: string;
  key: string;
  value: string;
}

export interface ValueMappingState {
  booleans: ValueMapRow[];
  roles: ValueMapRow[];
  subroles: ValueMapRow[];
  role_subroles: ValueMapRow[];
  divisions: ValueMapRow[];
}
