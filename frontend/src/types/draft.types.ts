// Live Draft types; the fields are documented on the balancer-service DTOs (src/schemas/draft.py).

import type { Narrow, Schema } from "@/types/api";
import type { FormField } from "@/types/forms.types";
import type { RoleRef } from "@/lib/roster/role-ref";

export type DraftStatus = DraftSession["status"];

export type DraftFormat = DraftSession["format"];

/**
 * A draft formation node's draft format rule (`config.draft_format`); `null`
 * on the node = snake. Normalized server-side: only `custom` keeps rules.
 */
export interface DraftFormatSettings {
  format: DraftFormat;
  round_rules: string[];
  avg_tie_seed_reverse: boolean;
}
export type DraftAutopickStrategy = DraftSession["autopick_strategy"];
/** A role code of the session's owner game (its rated dimension): the vocabulary is the game's, never a fixed list. */
export type DraftRole = string;
export type DraftPickStatus = DraftPick["status"];

/** A session's lifecycle verbs, for a tournament's draft and a mix lobby's alike. */
export type DraftLifecycleAction = "start" | "pause" | "resume" | "cancel" | "rollback";

export type DraftSession = Schema<"balancer.DraftSessionRead">;

export type DraftExportResponse = Schema<"balancer.DraftExportResponse">;

export type DraftTeam = Schema<"balancer.DraftTeamRead">;

/** One public registration answer, ready to render on the player card.
 *  Every custom question the organizer left PUBLIC reaches the draft board, and
 *  the server sends the field's CURRENT label and schema kind with each value so
 *  the draft client needs no form schema of its own. */
type DraftPlayerCustomField = Narrow<
  Schema<"balancer.DraftPlayerCustomFieldRead">,
  { type: FormField["kind"] }
>;

/** Where a role's resolved rank came from — mirrors `shared.domain.roster.RankSource`. */
type DraftRankSource = "author" | "registration" | "workspace" | "native" | "none";

export type DraftPlayer = Narrow<
  Schema<"balancer.DraftPlayerRead">,
  {
    role_sources: Record<string, DraftRankSource>;
    role_top_characters: Record<string, { entity_id: number | null; slug: string; image_path: string | null }[]>;
    custom_fields: DraftPlayerCustomField[];
  }
>;

export type DraftPick = Schema<"balancer.DraftPickRead">;

export type DraftBoard = Narrow<
  Schema<"balancer.DraftBoardSnapshot">,
  { players: DraftPlayer[] }
>;

// A slot code is a role code of the owner game's rated dimension, or the open-slot sentinel (`flex`); the shape
// the session was created with is the closed set, and names come from the scoped ontology.
export type DraftFeasibility = Schema<"balancer.DraftFeasibilityResponse">;

export type DraftPickOption = Schema<"balancer.DraftPickOptionRead">;

export type DraftPickOptionsResponse = Schema<"balancer.DraftPickOptionsResponse">;

/** The server's fit of every seatable (player, role) for one team, normalized 1..99. */
export type DraftTeamFitScore = Schema<"balancer.DraftTeamFitScore">;

export type DraftTeamFitResponse = Schema<"balancer.DraftTeamFitResponse">;

/** What the autopick would take for the team on the clock right now. */
export type DraftAutopickPreview = Schema<"balancer.DraftAutopickPreview">;

/** A captain's private pick queue ("My list"): the autopick's priority order. */
export type DraftTeamQueueResponse = Schema<"balancer.DraftTeamQueueResponse">;

export type DraftJournalAction =
  | "pick_made"
  | "pick_autopicked"
  | "pick_overridden"
  | "pick_extended"
  | "paused"
  | "resumed"
  | "rollback"
  | "started"
  | "completed"
  | "cancelled"
  | "player_role_added";

export type DraftJournalEntry = Narrow<
  Schema<"balancer.DraftJournalEntry">,
  { action: DraftJournalAction | (string & {}) }
>;

export type DraftJournalResponse = Narrow<
  Schema<"balancer.DraftJournalResponse">,
  { entries: DraftJournalEntry[] }
>;

export interface DraftPresenceState {
  users: Record<number, { last_active_at: string }>;
  anonymous_viewer_count: number;
}

export interface DraftEventData {
  session_id: number;
  status?: DraftStatus;
  pick_id?: number;
  overall_pick_no?: number;
  draft_team_id?: number;
  picked_player_id?: number | null;
  current_pick_index?: number | null;
  clock_expires_at?: string | null;
  /** On `draft.overtime_started`: when the main clock ran out. */
  overtime_started_at?: string | null;
  /** On `draft.clock_extended`: how many seconds the admin added. */
  added_seconds?: number;
  /** What the pick has left in a pause. */
  clock_remaining_ms?: number | null;
  count_bucket?: string;
  /** Why the draft paused, on `draft.blocked`. */
  blocked_reason?: string;
  /** Why an autopick fired, on `draft.autopicked`. Informational. */
  autopick_reason?: string;
  target_role?: DraftPick["target_role"];
  target_rank_value?: number | null;
  pick_version?: number;
  player_id?: number;
  player_version?: number;
  is_feasible?: boolean;
  user_ids?: number[];
  anonymous_viewer_count?: number;
  [key: string]: unknown;
}

// Request bodies.
export type DraftSessionCreateRequest = Schema<"balancer.DraftSessionCreateRequest">;

type DraftPoolCaptainInput = Omit<Schema<"balancer.DraftPoolCaptainInput">, "role"> & { role?: RoleRef | null };

export type DraftCaptainOrder = NonNullable<DraftSeedRequest["captain_order"]>;

export type DraftSeedRequest = Omit<Schema<"balancer.DraftSeedRequest">, "pool_captains"> & { pool_captains?: DraftPoolCaptainInput[] };

export type DraftSeedResponse = Schema<"balancer.DraftSeedResponse">;

export type DraftRoleEditRequest = Omit<Schema<"balancer.DraftRoleEditRequest">, "role"> & { role: RoleRef };

export type DraftRoleEditResponse = Schema<"balancer.DraftRoleEditResponse">;

/** Admin: add seconds to the current pick's clock (works while paused too). */
export type DraftPickExtendRequest = Schema<"balancer.DraftPickExtendRequest">;
