import type { RoleRef } from "@/lib/roster/role-ref";
import type { SlotCode } from "@/lib/roster/shape";
import type { Narrow, Schema } from "@/types/api";
import type { Statistics as BalancerStatistics } from "@/types/balancer.types";
import type { FormField, FormSchema } from "@/types/forms.types";
import type {
  RegistrationForm,
  SubscriptionOutcome,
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

export type SavedBalance = Omit<Schema<"balancer.BalanceRead">, "result_json"> & { result_json: InternalBalancePayload };

export type BalanceExportResponse = Schema<"balancer.BalanceExportResponse">;

/** Rank-only re-export (balance or draft): nothing was created or removed. */
export type RanksExportResponse = Schema<"balancer.RanksExportResponse">;

export type BalancerTournamentConfig = Schema<"balancer.BalancerTournamentConfigRead">;

export type BalancerTournamentConfigUpsertInput = Schema<"balancer.BalancerTournamentConfigUpsert">;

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

export type BalancerPlayerExportResponse = Schema<"tournament.BalancerPlayerExportResponse">;

/** Individual source of a rank-autofill stage chain. */
export type RankAutofillSourceKey = RegistrationRankAutofillStage["source"];

/**
 * The number the OW stage offers: the weekly `composite`, the `current` (latest ranked) rank, or
 * the week's `peak` — the highest rank a poll saw, so a lower bound on the real one.
 */
export type RankAutofillOwValue = NonNullable<RegistrationRankAutofillResponse["ow_value"]>;

/** One source in the autofill priority chain (order = list position). */
export type RegistrationRankAutofillStage = Schema<"tournament.BalancerRankAutofillStage">;

/** One rank the organizer put on one declared role. */
export type RegistrationTypedRank = Omit<Schema<"tournament.BalancerRegistrationTypedRank">, "role"> & { role: RoleRef };

export type RegistrationRankAutofillRequest = Omit<Schema<"tournament.BalancerRegistrationRankAutofillRequest">, "ranks"> & {
  ranks?: RegistrationTypedRank[] | null;
};

export type RegistrationRankAutofillRole = Schema<"tournament.BalancerRegistrationRankAutofillRole">;

export type RegistrationRankAutofillPlayer = Schema<"tournament.BalancerRegistrationRankAutofillPlayer">;

export type RegistrationRankAutofillResponse = Schema<"tournament.BalancerRegistrationRankAutofillResponse">;

export type BalancerRegistrationRankHistoryEntry = Schema<"tournament.BalancerRegistrationRankHistoryEntry">;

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

export type BalanceSaveInput = Omit<Schema<"balancer.BalanceSaveRequest">, "result_json"> & { result_json: InternalBalancePayload };

// ---------------------------------------------------------------------------
// Registration (admin)
// ---------------------------------------------------------------------------

export type AdminRegistrationForm = RegistrationForm;

export type AdminRegistrationFormUpsert = Omit<Schema<"tournament.RegistrationFormUpsert">, "open_profile_scope" | "form_schema"> & {
  open_profile_scope?: RegistrationForm["open_profile_scope"];
  form_schema: FormSchema;
};

/**
 * - `rank_value` is resolved by the roster engine: null for a role it could not rate (`rank_source: "none"`).
 * - `is_active` means "in play": ticked by the organizer AND rated. It is the one playability predicate; never bind a
 *   toggle to it, or an unrated role would flip its own checkbox off.
 * - `is_declared_active` is the organizer's tick, and what a toggle binds to.
 */
export type AdminRegistrationRole = Schema<"tournament.BalancerRegistrationRoleRead">;

/**
 * Role rows as SENT. `is_active` here writes the RAW declared column, which is
 * why the resolved read-only fields are absent: echoing `is_declared_active`,
 * `rank_source` or `ow_rank_value` back would be the client asserting the
 * resolver's own output as input.
 */
export type AdminRegistrationRoleInput = Omit<Schema<"tournament.BalancerRegistrationRoleInput">, "role"> & { role: RoleRef };

export type BalancerStatus = string;

export type BalancerCustomStatus = Schema<"tournament.BalancerRegistrationStatusRead">;

export type BalancerCustomStatusCreateInput = Schema<"tournament.BalancerRegistrationStatusCreate">;

export type BalancerCustomStatusUpdateInput = Schema<"tournament.BalancerRegistrationStatusUpdate">;

/**
 * One row of the organizer's registrations table.
 *
 * - `answers` is unfiltered: organizer-only questions and `organizer_notes` are part of it, the battle tags too.
 * - `best_rank` is the best rank over the PLAYABLE roles; read it instead of maxing `roles`.
 * - `profiles_open`, `subscription_outcome` and `tournament_history` are filled by the list read only.
 */
export type AdminRegistration = Omit<Schema<"tournament.BalancerRegistrationRead">, "subscription_outcome" | "tournament_history"> & {
  subscription_outcome: SubscriptionOutcome | null;
  tournament_history: TournamentHistoryEntry[];
};

export type AdminRegistrationCreateInput = Omit<Schema<"tournament.BalancerRegistrationCreateRequest">, "roles"> & {
  roles?: AdminRegistrationRoleInput[];
};

export type AdminRegistrationUpdateInput = Omit<Schema<"tournament.BalancerRegistrationUpdateRequest">, "roles"> & {
  roles?: AdminRegistrationRoleInput[] | null;
};

export type AdminGoogleSheetFeed = Schema<"tournament.BalancerGoogleSheetFeedRead">;

export type AdminGoogleSheetFeedUpsertInput = Schema<"tournament.BalancerGoogleSheetFeedUpsert">;

export type AdminGoogleSheetFeedSyncResponse = Schema<"tournament.BalancerGoogleSheetFeedSyncResponse">;

export type WorkspaceBalancerConfig = Schema<"balancer.WorkspaceBalancerConfigRead">;

export type WorkspaceBalancerConfigUpsert = Schema<"balancer.WorkspaceBalancerConfigUpsert">;

/** The ranker's knobs, per workspace: the open-rating scale and how hard the hidden rating pulls. */
export type WorkspaceRankerUpsert = Schema<"balancer.WorkspaceRankerUpsert">;

export type WorkspaceRankerRead = Schema<"balancer.WorkspaceRankerRead">;

export type WorkspaceRankerRebuildResponse = Schema<"balancer.WorkspaceRankerRebuildRead">;

export type AdminGoogleSheetMappingSuggestInput = Schema<"tournament.BalancerGoogleSheetMappingSuggestRequest">;

export type AdminGoogleSheetMappingSuggestResponse = Schema<"tournament.BalancerGoogleSheetMappingSuggestResponse">;

export type AdminGoogleSheetMappingPreviewInput = Omit<AdminGoogleSheetMappingPreviewInputV2, "sample_rows">;

export type AdminGoogleSheetMappingPreviewResponse = Pick<MappingPreviewResponseV2, "headers" | "sample_raw_row" | "parsed_fields">;

// ---------------------------------------------------------------------------
// Google Sheets mapping — catalog + multi-row preview (v2)
// ---------------------------------------------------------------------------

/** A single target the mapper can populate from the sheet. */
export type MappingTargetGroup = "identity" | "profile" | "roles" | "custom_fields";

export type MappingTargetDef = Narrow<
  Schema<"tournament.MappingTargetRead">,
  { group: MappingTargetGroup }
>;

export type MappingParserDef = Schema<"tournament.MappingParserRead">;

export type MappingValueCategoryName = "booleans" | "roles" | "subroles" | "role_subroles" | "divisions";

export type MappingValueCategory = Schema<"tournament.MappingValueCategoryRead">;

export type MappingCatalog = Narrow<
  Schema<"tournament.BalancerGoogleSheetMappingCatalogResponse">,
  { targets: MappingTargetDef[]; custom_fields: FormField[] }
>;

/** A per-target validation error returned by PUT (422) / preview / sync. */
export type MappingFieldError = Schema<"tournament.MappingPreviewFieldError">;

export type MappingPreviewDisposition = MappingPreviewRow["disposition"];

export type MappingPreviewRow = Schema<"tournament.MappingPreviewRow">;

export type MappingPreviewResponseV2 = Schema<"tournament.BalancerGoogleSheetMappingPreviewResponse">;

export type AdminGoogleSheetMappingPreviewInputV2 = Schema<"tournament.BalancerGoogleSheetMappingPreviewRequest">;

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
