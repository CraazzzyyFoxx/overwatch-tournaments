// Admin CRUD Types

import type { RoleRef } from "@/lib/roster/role-ref";
import type { Narrow, Schema } from "@/types/api";
import type { CatalogEntityRead, CatalogKind } from "@/types/catalog.types";

// ─── Global Settings (parser.*) ───────────────────────────────────────────────

export type SettingRead = Schema<"stats.SettingRead">;

export type SettingUpsertInput = Schema<"stats.SettingUpsert">;

type RankCollectionScope = "registrations_only" | "all";

export interface RankCollectionConfig {
  enabled: boolean;
  interval_seconds: number;
  batch_size: number;
  rate_limit_per_minute: number;
  scope: RankCollectionScope;
  extra_accounts_per_registration: number;
  max_consecutive_failures: number;
  backoff_base_seconds: number;
  /** Self-pace each tick to cover the in-scope population once per interval. */
  auto_pace: boolean;
  /** Random spread on (re)schedule, fraction of the interval. 0 = exact. */
  jitter_fraction: number;
  /** Hard ceiling on per-tick claims under auto_pace. null = derive from rate budget. */
  max_per_tick: number | null;
}

// ─── Rank collection status / manual trigger (parser admin) ────────────────────

export type RankCollectionStatusRow = Schema<"stats.CollectionStatusRead">;

export type CollectTriggerInput = Schema<"stats.CollectTriggerRequest">;

export type CollectTriggerResult = Schema<"stats.CollectTriggerResponse">;

export type RankFetchLogRow = Schema<"stats.FetchLogRead">;

export interface RankFetchLogQuery {
  status?: string;
  source?: string;
  before_id?: number;
  limit?: number;
}

// ─── Rank collection health stats (parser admin) ───────────────────────────────

export type RankCollectionStats = Schema<"stats.RankCollectionStats">;

export type CareerHealth = Schema<"stats.CareerHealth">;
export type CareerProblem = Schema<"stats.CareerProblem">;

// ─── Subscription collection (parser admin) ────────────────────────────────────

export type SubscriptionCollectionStats = Schema<"stats.SubscriptionCollectionStats">;

export type SubscriptionCheckLogRow = Schema<"stats.SubscriptionCheckLogRead">;

export interface SubscriptionCheckLogQuery {
  state?: string;
  source?: string;
  provider?: string;
  user_id?: number;
  before_id?: number;
  limit?: number;
}

export type SubscriptionUserCollectionRow = Schema<"stats.SubscriptionUserCollectionRead">;

export type SubscriptionCollectTriggerInput = Schema<"stats.SubscriptionCollectTriggerRequest">;

export type SubscriptionCollectTriggerResult = Schema<"stats.SubscriptionCollectTriggerResponse">;

export interface SubscriptionCollectionConfig {
  enabled: boolean;
  interval_seconds: number;
  batch_size: number;
}

// ─── Twitch stream poller ────────────────────────────────────────────────────

/** Value of the `stream.collection` setting. Backend bounds: interval 30..3600s,
 *  batch 1..100 (Helix `GET /streams` caps at 100 ids per call). */
export interface StreamCollectionConfig {
  enabled: boolean;
  interval_seconds: number;
  batch_size: number;
}

/** Outcome of the last poll tick. Mirrors the backend `StreamPollStatus` literal
 *  (and the `status` label on `stream_poll_ticks_total`) so the panel, the API and
 *  Grafana never disagree. */
export type StreamPollStatus =
  | "ok"
  | "empty"
  | "truncated"
  | "not_configured"
  | "rate_limited"
  | "unauthorized"
  | "unavailable"
  | "error";

/**
 * Poller health. Platform-wide, not per-workspace: there is one poller and one
 * Redis key, so the read wants the GLOBAL `stream.read` and carries no
 * `workspace_id`.
 */
export type StreamPollHealth = Schema<"stream.StreamPollHealthRead">;

/** One recorded poll tick, newest first from `GET /api/v1/streams/health/ticks`.
 *  Same outcome `StreamPollHealth` reports for the latest tick. */
export type StreamPollTick = Schema<"stream.StreamPollTickRead">;

// ─── Tournament ──────────────────────────────────────────────────────────────

import type {
  TournamentStatus
} from "@/types/tournament.types";

/** One row of an `individual_swiss` stage's personal table (public read, also what the admin pins and locks). */
export type PlayerStanding = Schema<"tournament.PlayerStandingRead">;
/** The qualifiers and playoff captains a lock froze. */
export type QualificationLock = Schema<"tournament.QualificationLockRead">;
export type PlayerStandingPin = Schema<"tournament.PlayerStandingPinRead">;

/** A past tournament `TournamentCreateInput.copy_from_id` may name. */
export type TournamentCopySource = Schema<"tournament.TournamentCopySource">;

export type TournamentCreateInput = Schema<"tournament.TournamentCreate">;

export type TournamentUpdateInput = Schema<"tournament.TournamentUpdate">;

/** A sponsor's editable fields. The logo travels on its own (`adminService.uploadSponsorLogo`). */
export type TournamentSponsorInput = Required<Omit<Schema<"tournament.TournamentSponsorCreate">, "tournament_id">>;

interface TournamentPreviewAccessUser {
  id: number;
  name: string;
  avatar_url?: string | null;
}

export interface TournamentPreviewAccessEntry {
  id: number;
  tournament_id: number;
  auth_user_id: number;
  created_at: string;
  user?: TournamentPreviewAccessUser | null;
}

/**
 * Readiness aggregate for the hub living checklist (D13, §7.1).
 * Mirrors backend/tournament-service/src/services/dashboard/readiness.py. Field
 * groups are masked by the caller's permissions: `tournament.read` gates the
 * setup/bracket/logs/standings group, `team.read` the registration/pool/
 * balance/draft group, `match.read` the result counts, `achievement.read` the
 * evaluation status — a masked group arrives as `null` and the checklist
 * renders "no-access" instead of zeros (D16).
 */
export type TournamentReadiness = Narrow<
  Schema<"tournament.TournamentReadiness">,
  { status: TournamentStatus }
>;

// ─── Stage Admin ────────────────────────────────────────────────────────────

/** Each regulation field is optional; a sent field replaces that field whole. */
export type StageCreateInput = Schema<"tournament.StageCreate">;

export type StageUpdateInput = Schema<"tournament.StageUpdate">;

export type StageItemCreateInput = Schema<"tournament.StageItemCreate">;

export type StageItemInputCreateInput = Schema<"tournament.StageItemInputCreate">;

export type StageItemInputUpdateInput = Schema<"tournament.StageItemInputUpdate">;

/** `POST /admin/encounters/{id}/swap-slot`: exchange the teams in two bracket seats. */
export type EncounterSwapSlotInput = Schema<"tournament.EncounterSwapSlotInput">;

export type EncounterSlotSwapRead = Schema<"tournament.EncounterSlotSwapRead">;

export type StageMergeGroupStagesInput = Schema<"tournament.MergeGroupStagesRequest">;

/**
 * One match of the bracket a stage would generate — `GET
 * /admin/stages/{id}/bracket-preview`, i.e. the real generator's skeleton.
 *
 * `local_id` is 1-based and skeleton-local, and `sources[].local_id` points at
 * another row of the same response rather than at an encounter, because these
 * matches have no encounter row yet.
 */
export interface StageBracketPreviewMatch {
  local_id: number;
  round: number;
  is_third_place?: boolean;
  /** "A vs. B", with the wired teams' names when they are known. */
  name: string;
  best_of: number;
  slot_count: number;
  /** The wired team of each seat in slot order, `null` while TBD. */
  team_ids: (number | null)[];
  sources: {
    local_id: number;
    /** Place in the source match's standing; 1 is first. */
    source_position: number;
    /** Seat of this match the edge fills, `1..slot_count`. */
    slot: number;
  }[];
}

/** Who an elimination stage takes in by its source stage's table as it stands: `GET /admin/stages/{id}/feed-seats`. */
export interface StageFeedSeats {
  /** `tied`: the source stage ended, but a tie straddles the cut. Null: no single earlier stage feeds this one. */
  status: "tentative" | "tied" | "final" | null;
  /** Teams the rule lets through; null while that is not certain. */
  count: number | null;
  /** Places the stage's matches, custom layout or hand-made slots have; null when the bracket will follow the rule. */
  places: number | null;
  /** In seed order, the lower bracket's starters last. */
  seats: { team_id: number | null; name: string | null; lower: boolean }[];
}

/**
 * Where one slot of a template match gets its team: exactly one of `seed` or
 * `source_match` is set.
 *
 * `seed` is a placeholder label — `"U3"` is the third upper-bracket seed, `"L1"`
 * the first lower one — and `source_match` names another `TemplateMatch.id` in
 * the same template whose place `source_position` (1 = first) this slot takes.
 */
export type TemplateSlot =
  | { seed: string; source_match?: null; source_position?: null }
  | { source_match: number; source_position: number; seed?: null };

/** One seat of a template match: `slot` is numbered `1..n` the way the encounter seats it. */
type TemplateMatchSlot = TemplateSlot & { slot: number };

type TemplateMatch = Omit<Schema<"tournament.TemplateMatch">, "slots"> & { slots: TemplateMatchSlot[] };

/**
 * A stage's bracket drawn without teams — the blueprint every generation path
 * builds from. Order inside a round is the order of `matches`.
 */
export type BracketTemplate = Omit<Schema<"tournament.BracketTemplate">, "matches"> & { matches: TemplateMatch[] };

/** One reason a template was refused, from the PUT's 422 `problems` array. */
export interface TemplateProblem {
  match_id: number | null;
  slot: number | null;
  code: string;
  message: string;
}

/**
 * `GET/PUT/DELETE /admin/stages/{id}/bracket-template`.
 *
 * `custom` says whether the stage has a saved template; without one `template`
 * is what its format generates for `seeds` right now, or `null` when fewer than
 * two upper seeds are known and there is nothing to draw.
 */
export type BracketTemplateRead = Omit<Schema<"tournament.BracketTemplateRead">, "template"> & { template: BracketTemplate | null };


// ─── Team ────────────────────────────────────────────────────────────────────

export type TeamCreateInput = Schema<"tournament.TeamCreate">;

export type TeamUpdateInput = Schema<"tournament.TeamUpdate">;

export type ChallongeTeamMapping = Schema<"tournament.ChallongeTeamMapping">;

export type ChallongeTeamSyncRequest = Schema<"tournament.ChallongeTeamSyncRequest">;

export type ChallongeTeamPreviewTeam = Schema<"tournament.ChallongeTeamPreviewTeam">;

export type ChallongeTeamPreviewParticipant = Schema<"tournament.ChallongeTeamPreviewParticipant">;

export type ChallongeTeamSyncPreview = Schema<"tournament.ChallongeTeamSyncPreview">;

export type ChallongeTeamSyncResult = Schema<"tournament.ChallongeTeamSyncResult">;

// ─── Player ──────────────────────────────────────────────────────────────────

export type PlayerCreateInput = Omit<Schema<"tournament.PlayerCreate">, "role"> & { role: RoleRef | null };

export type PlayerUpdateInput = Omit<Schema<"tournament.PlayerUpdate">, "role"> & { role?: RoleRef | null };

export type PlayerSubRole = Schema<"tournament.PlayerSubRoleRead">;

export type PlayerSubRoleCreateInput = Schema<"tournament.PlayerSubRoleCreate">;

export type PlayerSubRoleUpdateInput = Schema<"tournament.PlayerSubRoleUpdate">;

// ─── Encounter ───────────────────────────────────────────────────────────────

/**
 * Statuses a plain field edit may set. Completion moves score, status,
 * result_status and the audit row together, so it has its own endpoint.
 */
export type EncounterEditableStatus = "OPEN" | "PENDING";

/** `POST /admin/encounters/{id}/result`: a reason is mandatory — an admin result overrides what the participants said. */
export type EncounterSetResultInput = Schema<"tournament.SetResultIn">;

export type EncounterResultRead = Schema<"tournament.EncounterResultRead">;

export type EncounterResultAuditRead = Narrow<
  Schema<"tournament.EncounterResultAuditRead">,
  { snapshot_scope: "encounter" | "game" }
>;

/**
 * One line of the pre-game room's journal: the room's own events merged with
 * the encounter's result audit, newest first. `action` is open-ended on the
 * wire — an unknown one is rendered generically rather than dropped.
 */
export type PregameRoomHistoryEntry = Schema<"tournament.PregameRoomHistoryEntry">;

export type PregameRoomHistoryRead = Schema<"tournament.PregameRoomHistoryRead">;

/**
 * One participation's report inside an admin reports row. Mirrors the backend
 * `TeamReportRead` — the same shape the public encounter read returns.
 */
export type AdminCaptainReport = Schema<"tournament.TeamReportRead">;

/** One live seat of an encounter, as an admin list row names it. */
export type EncounterParticipationRef = Schema<"tournament.EncounterParticipationRef">;

export type EncounterReportsRow = Schema<"tournament.EncounterReportsRow">;

export type EncounterReportsStats = Schema<"tournament.EncounterReportsStats">;

/**
 * Filters shared by the list and its counters. The server applies the scope
 * fields to both but the chip fields only to the list, so a chip reports how
 * many rows it would select rather than how many it already has.
 */
export interface EncounterReportsQuery {
  workspace_id: number;
  page?: number;
  per_page?: number;
  query?: string;
  tournament_id?: number | null;
  stage_id?: number | null;
  result_status?: string[];
  mismatch_only?: boolean;
  reported_count?: number | null;
}

// ─── Pre-game rooms overview ─────────────────────────────────────────────────

/**
 * Where an encounter stands in the pre-game sequence, as the server decides it
 * (readiness → map veto → hero bans → per-map reports). `teams_unknown` is a
 * bracket slot nobody has filled yet; `idle` is "nothing is waiting on anyone".
 */
export type PregameRoomPhase =
  | "teams_unknown"
  | "readiness"
  | "map"
  | "hero"
  | "report"
  | "done"
  | "idle";

/** Why a row is listed as needing someone. Rendered as chips, never as prose. */
export type PregameRoomAttention =
  | "game_disputed"
  | "result_disputed"
  | "awaiting_choice"
  | "overdue"
  | "maps_missing"
  | "late_not_ready";

/**
 * One pick-ban kind of one encounter, flattened for the overview: enough to
 * say whose turn it is and how long they have had it, without the room's full
 * state. `status: null` means the kind is configured but no session exists —
 * `reason` then carries the server's `REASON_*` string for why not.
 */
export type PregameKindSummary = Schema<"tournament.PregameKindSummary">;

export type PregameRoomRow = Schema<"tournament.PregameRoomRow">;

export type PregameRoomsRead = Schema<"tournament.PregameRoomsRead">;

/**
 * The ingestion record a parsed match came from. Deliberately thinner than the
 * log console's own row: this is provenance for one map, not the log's
 * lifecycle.
 */
export type LogRecordRef = Schema<"tournament.LogRecordRef">;

/**
 * One parsed match — a single played map, as the log parser produced it. `participants` carries every seat with
 * its official result and observed team facts (`team_facts.score`); a deleted source team is `tournament_team_id: null`.
 */
export type AdminMatchRow = Narrow<
  Schema<"tournament.AdminMatchRow">,
  { map: CatalogEntityRead }
>;

export type AdminMatchDetail = Schema<"tournament.AdminMatchDetail">;

export interface AdminMatchesQuery {
  workspace_id: number;
  page?: number;
  per_page?: number;
  query?: string;
  tournament_id?: number | null;
  encounter_id?: number | null;
  map_id?: number | null;
  log_status?: LogProcessingStatus[];
  unlinked_only?: boolean;
  /** One installed game's maps; `null`/absent is every game of the workspace. */
  discipline?: string | null;
}

export type EncounterCreateInput = Narrow<
  Schema<"tournament.EncounterCreate">,
  { status?: EncounterEditableStatus }
>;

/**
 * A field edit. Seats are not edited here: a seat changes hands through the
 * slot swap, and a standing is written only by the result writer.
 */
export type EncounterUpdateInput = Narrow<
  Schema<"tournament.EncounterUpdate">,
  { status?: EncounterEditableStatus }
>;

/** The observed score is the only editable team fact; participants are addressed by `encounter_team_id`. */
export type MatchUpdateInput = Schema<"tournament.MatchUpdate">;

// ─── Standing ────────────────────────────────────────────────────────────────

export type StandingUpdateInput = Schema<"tournament.StandingUpdate">;

// ─── User ────────────────────────────────────────────────────────────────────

export type UserCreateInput = Schema<"app.UserCreate">;

export type UserUpdateInput = Schema<"app.UserAdminUpdate">;

export type UserMergeFieldChoice = "source" | "target";

export type AuthMergePolicy = Schema<"app.AuthMergePolicy">;

export type AuthMergePreview = Schema<"app.AuthMergePreview">;

export type UserMergePreviewRequest = Schema<"app.UserMergePreviewRequest">;

export type UserMergeFieldPolicy = Required<Schema<"app.UserMergeFieldPolicy">>;

export type UserMergeIdentitySelection = Required<Schema<"app.UserMergeIdentitySelection">>;

export type UserMergeExecuteRequest = Schema<"app.UserMergeExecuteRequest">;

export type UserMergeIdentityOption = Schema<"app.UserMergeIdentityOption">;

type UserMergeFieldOptions = Narrow<
  Schema<"app.UserMergeFieldOptions">,
  Record<"name" | "avatar_url", Record<UserMergeFieldChoice, string | null>>
>;

export type UserMergePreviewResponse = Narrow<
  Schema<"app.UserMergePreviewResponse">,
  { field_options: UserMergeFieldOptions }
>;

export type UserMergeExecuteResponse = Schema<"app.UserMergeExecuteResponse">;

// Unified social-account admin inputs
export type SocialAccountCreateInput = Schema<"app.SocialAccountCreate">;

export type SocialAccountUpdateInput = Schema<"app.SocialAccountUpdate">;

export type SocialVisibilityInput = Schema<"app.SocialVisibilityUpdate">;

// ─── Catalog aliases ─────────────────────────────────────────────────────────

/** `character|map|mode` are catalog entities an alias can name; `stat|event|role` are undeclared module codes. */
export type CatalogAliasMissKind = CatalogKind | "stat" | "event" | "role";

/**
 * One unresolved name as the API sends it. Upserted per `(discipline, kind, raw_name)`, so `occurrences` counts how
 * often the gap actually bites. A `role` miss carries `dimension:role` as its `raw_name`.
 */
export type CatalogAliasMissRead = Schema<"app.CatalogAliasMissRead">;

export interface CatalogAliasMissQuery {
  page?: number;
  per_page?: number;
  discipline?: string;
  kind?: CatalogAliasMissKind;
  include_resolved?: boolean;
}

export type CatalogAliasAttachInput = Schema<"app.CatalogAliasAttach">;

// ─── Achievement Rule Engine ──────────────────────────────────────────────────

export type AchievementCategory = "overall" | "hero" | "division" | "team" | "standing" | "match";
export type AchievementScope = "global" | "tournament" | "match";
export type AchievementGrain = "user" | "user_tournament" | "user_match";

export type AchievementRule = Narrow<
  Schema<"stats.AchievementRuleRead">,
  { category: AchievementCategory; scope: AchievementScope; grain: AchievementGrain }
>;

export type AchievementRuleCreateInput = Narrow<
  Schema<"stats.AchievementRuleCreate">,
  { category: AchievementCategory; scope: AchievementScope; grain: AchievementGrain }
>;

/** An edit never carries `discipline` (immutable) and never `hero_id` (retired); the server rejects both. */
export type AchievementRuleUpdateInput = Narrow<
  Schema<"stats.AchievementRuleUpdate">,
  Partial<{ category: AchievementCategory; scope: AchievementScope; grain: AchievementGrain }>
>;

// Every AchievementRule field except the ones tied to this specific
// installation (id, workspace_id, created_at, updated_at), which a portable
// import/export snapshot must not carry.
export type AchievementRuleExportEnvelope = Schema<"stats.AchievementRuleExportEnvelope">;

export type AchievementRuleImportResult = Schema<"stats.AchievementRuleImportResult">;

export type AchievementLibraryWorkspace = Schema<"stats.AchievementLibraryWorkspaceRead">;

export type AchievementLibraryRule = Narrow<
  Schema<"stats.AchievementLibraryRuleRead">,
  { category: AchievementCategory }
>;

export type EvaluationRunRead = Narrow<
  Schema<"stats.EvaluationRunRead">,
  { status: "queued" | "running" | "done" | "partial" | "failed" }
>;

export type SeedResultRead = Schema<"stats.SeedResultRead">;

export type HardResetResultRead = Narrow<
  Schema<"stats.HardResetResultRead">,
  { run: EvaluationRunRead }
>;

export type ConditionTreeValidateResponse = Schema<"stats.ConditionTreeValidateResponse">;

export type AchievementOverrideCreateInput = Narrow<
  Schema<"stats.OverrideCreate">,
  { action: "grant" | "revoke" }
>;

export type AchievementOverrideRead = Narrow<
  Schema<"stats.OverrideRead">,
  { action: "grant" | "revoke" }
>;

export type ConditionTypeInfo = Schema<"stats.ConditionTypeInfo">;

// ─── Challonge Sync ─────────────────────────────────────────────────────────

export interface ChallongeSyncLogEntry {
  id: number;
  created_at: string;
  source_id: number | null;
  direction: "import" | "export";
  operation: string | null;
  entity_type: string;
  entity_id: number | null;
  challonge_id: number | null;
  status: "success" | "failed" | "conflict";
  conflict_type: string | null;
  /**
   * Structured detail for the row. An import failure caused by unmapped teams
   * carries `missing_participant_ids`, which the integrations card groups on
   * rather than parsing `error_message`.
   */
  payload_json?: Record<string, unknown> | null;
  before_json?: Record<string, unknown> | null;
  after_json?: Record<string, unknown> | null;
  error_message: string | null;
}

/** The Challonge plan's request quota as the backend counts it; `remaining` is 0 while `spent_until` is set. */
export type ChallongeBudget = Schema<"tournament.ChallongeBudgetRead">;

// ─── Discord Channel Sync ─────────────────────────────────────────────────────

export type DiscordChannelRead = Schema<"discord.DiscordChannelRead">;

export type DiscordChannelInput = Schema<"discord.DiscordChannelUpsert">;

// ─── Tournament voice channels ────────────────────────────────────────────────

export type VoiceSettings = Schema<"tournament.VoiceSettings">;

export type VoiceStatus = Schema<"tournament.VoiceStatus">;

// ─── Log Processing ───────────────────────────────────────────────────────────

export type LogProcessingStatus = Schema<"stats.IngestJobStatus">;

export type LogProcessingRecord = Narrow<
  Schema<"stats.LogRecordRead">,
  { status: LogProcessingStatus }
>;

export type LogRetryRequest = Schema<"stats.LogRetryRequest">;

/** Maps every document team key to the `encounter.team` id seated in the game. */
export type LogBindRequest = Schema<"stats.BindIngestRequest">;

/** Where an unbound log probably belongs; null and empty are "not proven". Never an occupied game. */
export type LogBindSuggestion = Schema<"stats.BindSuggestionRead">;

/** Machine codes of a refused bind/reparse/retry (`ApiError.details[].code`). */
export type LogOperationErrorCode =
  | "expected_revision_required"
  | "stale_revision"
  | "stale_binding"
  | "binding_mismatch"
  | "binding_map_mismatch"
  | "replace_map_unconfirmed"
  | "identity_conflict"
  | "invalid_team_map"
  | "binding_target_not_found"
  | "ingest_busy"
  | "ingest_pending"
  | "reparse_required"
  | "job_not_done";

/** Unoccupied: `match_id`/`ingest_job_id` null and `revision` 0. Historical observations are never replaceable. */
export type GameObservationRead = Schema<"stats.GameObservationRead">;

/** `IngestJobRead` as the bind endpoint commits it. */
export type LogBindResponse = Schema<"stats.IngestJobRead">;

export type LogHistoryResponse = Narrow<
  Schema<"stats.LogHistoryResponse">,
  { items: LogProcessingRecord[] }
>;

/** Aggregate over the whole scope, not the page the console happens to show. */
export type LogProcessingStats = Schema<"stats.LogStatsRead">;

export type LogUploadError = Schema<"stats.LogUploadError">;

export type LogUploadResponse = Schema<"stats.LogUploadResponse">;

/** Mirrors the upload contract: a tournament, a mix encounter, or a mix lobby the server resolves to its live/last match. */
export type LogUploadScope =
  | { tournamentId: number; encounterId?: number | null }
  | { customGameId: number; encounterId: number }
  | { customGameId: number; lobbyIndex: number };

// ─── Bulk Operations ─────────────────────────────────────────────────────────

export interface BulkOperationResult {
  success: boolean;
  count: number;
  errors?: string[];
}

export type TournamentComputationJob = Schema<"tournament.TournamentComputationJobRead">;


// ─── Platform audit log ──────────────────────────────────────────────────────

/** Curated set the backend writes today. `source` stays a `string` on the wire. */
export type AuditSource = "admin" | "api_key" | "challonge" | "discord" | "scheduler" | "system";

export type AuditLogRead = Schema<"app.AuditLogRead">;

/** Whitelisted server-side; anything else is a 422 from the query model. */
export type AuditSortField =
  | "created_at"
  | "id"
  | "action"
  | "source"
  | "actor_label"
  | "entity_type";

export interface AuditLogQuery {
  workspace_id?: number | null;
  entity_type?: string | null;
  entity_id?: number | null;
  action?: string | null;
  actor_user_id?: number | null;
  page?: number;
  /** 1..200 server-side. */
  per_page?: number;
  sort?: AuditSortField | null;
  order?: "asc" | "desc";
  search?: string | null;
  /** ISO timestamp: only rows created at or after it. */
  since?: string | null;
  /** Drops one actor's rows; machine rows (no actor) stay. */
  exclude_actor_user_id?: number | null;
  /** Comma-separated `AuditSource` values; an unknown one is a 422. */
  source?: string | null;
  /**
   * Client-side only (hence camelCase, unlike the wire params above): drops the
   * ambient `workspace_id` injection. The only way to reach platform rows
   * (`workspace_id IS NULL`), and a 422 for anyone but a superuser.
   */
  allWorkspaces?: boolean;
}
