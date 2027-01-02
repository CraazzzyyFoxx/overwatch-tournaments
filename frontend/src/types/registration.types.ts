import type { Narrow, Schema } from "@/types/api";
import type { DivisionGridVersion } from "@/types/workspace.types";

export type SubroleOption = Schema<"tournament.SubroleOption">;

/** Workspace sub-role catalog keyed by registration role code of the owner game's rated dimension. */
export type SubroleCatalog = Record<string, SubroleOption[]>;

// ---------------------------------------------------------------------------
// Admission — the server's one answer to "is this player in?"
// ---------------------------------------------------------------------------

/** The composed decision. Mirrors `shared.services.admission.AdmissionDecision`.
 *
 *  This is the ONLY thing the client may switch on. Five separate re-derivations
 *  of it used to live in the UI — a badge, a grouping key, a sort ordinal, a
 *  search string — and two of them silently disagreed with the other three
 *  because nothing forced them to agree. */
export type AdmissionDecision = Admission["decision"];

export type AdmissionReason = Schema<"tournament.AdmissionReasonRead">;

export type RequirementVerdict = Schema<"tournament.RequirementVerdictRead">;

export type Admission = Schema<"tournament.AdmissionRead">;

/** Composed admission answer over the tournament's subscription requirement.
 *  Only `refused` blocks — `undetermined` fails open, exactly like an unknown
 *  `profiles_open`. Mirrors `shared.subscriptions.Outcome` on the backend. */
export type SubscriptionOutcome = "satisfied" | "refused" | "undetermined";

/** Tri-state verdict for one provider. `unknown` never blocks. */
type SubscriptionState = "active" | "inactive" | "unknown";

export type SubscriptionProviderVerdict = Narrow<
  Schema<"tournament.SubscriptionProviderVerdictRead">,
  { state: SubscriptionState }
>;

/** One `{provider, min_tier_rank}` row of the tournament's requirement. */
export type SubscriptionProviderRequirement = {
  provider: string;
  min_tier_rank?: number;
};

/** `{mode, requirements}` as stored in `subscription_requirement_json`.
 *  `any` = one provider is enough, `all` = every listed provider. Each provider
 *  carries its own threshold: Boosty "Уровень 2" and Twitch "Tier 2" are
 *  unrelated scales. */
export type SubscriptionRequirement = {
  mode?: "any" | "all";
  requirements?: SubscriptionProviderRequirement[];
};

/** Response of `GET /tournaments/{id}/subscription/me`. */
export type SubscriptionStatus = Narrow<
  Schema<"tournament.SubscriptionStatusRead">,
  {
    mode: "any" | "all" | null;
    outcome: SubscriptionOutcome | null;
    verdicts: Record<string, SubscriptionProviderVerdict>;
  }
>;

/** Which mechanism may prove a subscription.
 *
 *  `live` is provider-agnostic on purpose: it means the provider's own signal —
 *  Discord roles for Boosty, the Helix subscriptions endpoint for Twitch. Naming it
 *  after either would be a lie for the other. */
export type VerificationMethod = "live" | "code" | "any";

/** One `discord role -> tier` mapping. `role_id` is a string: a Discord snowflake
 *  exceeds 2**53 and must never round-trip through a float. */
export type SubscriptionRoleTier = Schema<"tournament.RoleTierRead">;

/** A code being saved. Plaintext is hashed server-side; the digest form lets the
 *  redacted read model round-trip without double-hashing. */
export type SubscriptionCodeUpsert = Schema<"tournament.ChallengeCodeUpsert">;

export type SubscriptionProviderConfigRead = Narrow<
  Schema<"tournament.SubscriptionProviderConfigRead">,
  { verification_method: VerificationMethod }
>;

export type SubscriptionProviderConfigListResponse = Narrow<
  Schema<"tournament.SubscriptionProviderConfigListResponse">,
  { configs: SubscriptionProviderConfigRead[] }
>;

/** Omitting a field keeps whatever is stored. That matters most for `codes`:
 *  the admin never sees the existing ones, so a plain save must not wipe them. */
export type SubscriptionProviderConfigUpsert = Narrow<
  Schema<"tournament.SubscriptionProviderConfigUpsert">,
  { verification_method?: VerificationMethod }
>;

/** The subscription rule a whole workspace enforces, shared by every tournament
 *  in it. Read and written on the workspace, exactly like the provider config
 *  above: an organizer configures admission once, not per tournament. */
export type WorkspaceSubscriptionRequirementRead = Narrow<
  Schema<"tournament.WorkspaceSubscriptionRequirementRead">,
  { requirement: SubscriptionRequirement }
>;

/** Same shape as the read because the rule is replaced wholesale. A partial
 *  merge of an admission rule would be a silent policy change. */
export type WorkspaceSubscriptionRequirementUpsert = Narrow<
  Schema<"tournament.WorkspaceSubscriptionRequirementUpsert">,
  { requirement: SubscriptionRequirement }
>;

export type RegistrationForm = Narrow<
  Schema<"tournament.RegistrationFormRead">,
  { open_profile_scope: "main" | "all"; subscription_requirement_json: SubscriptionRequirement }
>;

export type RegistrationStatus = string;

export type TournamentHistoryEntry = Schema<"tournament.TournamentHistoryEntry"> & {
  /** Rehydrated from `RegistrationListResponse.division_grids` by `listRegistrations` for in-component use. */
  division_grid_version?: DivisionGridVersion | null;
};

/** Inline team summary carried by every roster row. Mirrors the backend's
 *  `RegistrationTeamBrief`; the full model lives in `registration-team.types.ts`. */
type RegistrationTeamBrief = Narrow<
  Schema<"tournament.RegistrationTeamBrief">,
  { status: "forming" | "complete" | "rejected" | "disbanded" }
>;

/**
 * Why the server refused a self-edit. Mirrors
 * `services.registration.self_edit.SelfEditPolicy.reason`, and doubles as the
 * `detail` of the 409 the write path raises — one vocabulary, translated once
 * under `registration.edit.reason.*`.
 */
export type EditLockedReason =
  | "status_locked"
  | "checked_in"
  | "window_closed"
  | "nothing_editable";

/**
 * One player's entry at a registration node.
 *
 * - `primary_handle` is the PRIMARY handle of the first game identity in the tournament's provider, and the key the
 *   Google-Sheets feed matches on.
 * - `answers` is keyed by field key. A public read strips the `organizers`-only fields, so an absent key means "not
 *   asked, not answered, or not yours to see", never "empty".
 * - `can_edit`, `edit_locked_reason` and `edit_writable_keys` are the server's answer for the CURRENT caller. Never
 *   re-derive them from `FormField.editable`: the server also folds in the system floors and the never-answered rule.
 * - `status_reason` and the `queue_*` places are set only on the caller's own registration reads.
 */
export type Registration = Narrow<
  Schema<"tournament.RegistrationRead">,
  {
    status_meta: StatusMeta | null;
    balancer_status_meta: StatusMeta | null;
    subscription_outcome: SubscriptionOutcome | null;
    subscription_verdicts: Record<string, SubscriptionProviderVerdict> | null;
    team: RegistrationTeamBrief | null;
    edit_locked_reason: EditLockedReason | null;
  }
> & {
  /** List rows only. Capped to the most recent few entries; see `tournament_history_count` for the true total. */
  tournament_history?: TournamentHistoryEntry[];
  tournament_history_count?: number;
};

/** Envelope returned by `GET /tournaments/{id}/registration/list`. Division grid
 *  versions are deduplicated into `division_grids` (keyed by version id) and
 *  referenced from each history entry via `division_grid_version_id`. */
export interface RegistrationListResponse {
  registrations: Registration[];
  division_grids: Record<string, DivisionGridVersion>;
  /** Server answer to `hide_registrations`: when true, `registrations` is empty
   *  and `total` + `role_counts` are the whole payload. */
  hidden: boolean;
  /** Live registrations, withdrawn excluded — the same count on both paths, so
   *  the number does not move when the organizer flips the toggle. The visible
   *  `registrations` still include withdrawn rows, so this can be smaller. */
  total: number;
  /** Primary role code -> count. Server-computed on both paths. */
  role_counts: Record<string, number>;
  max_participants: number | null;
}

export type RegistrationRole = Schema<"tournament.RegistrationRoleRead">;

export interface RoleInput {
  role: string;
  subrole?: string;
  is_primary: boolean;
  /** Ordered hero slugs (top picks). */
  top_heroes?: string[];
}

/**
 * The whole write payload, for both the first submission and every edit.
 *
 * There is nothing else on the wire: the server rejects unknown keys outright,
 * so a stale client sending `primary_handle` at the top level is refused rather
 * than silently half-applied. `form_version_id` is the version the answers were
 * written against; a schema change since then is a 409 `form_version_stale`.
 */
export type RegistrationSubmitInput = Required<Schema<"tournament.RegistrationSubmit">>;

/** What a new sign-up opens with: the caller's last entry in the same game, cut to what this form asks and accepts. */
export type PreviousAnswers = Schema<"tournament.PreviousAnswersRead">;

/**
 * Registration / balancer status metadata. Lives here rather than in
 * `balancer-admin.types` because the public status badges render it — they had
 * no business importing an admin-only type module.
 */
export type StatusScope = "registration" | "balancer";
export type StatusKind = "builtin" | "custom";

export type StatusMeta = Schema<"tournament.StatusMetaRead">;
