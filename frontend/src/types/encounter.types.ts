import type { Narrow, Schema } from "@/types/api";
import { Team } from "@/types/team.types";
import {
  EncounterGame,
  EncounterResultSource,
  EncounterResultStatus,
  StageSummary,
  Tournament,
} from "@/types/tournament.types";

/**
 * One incoming advancement edge: place `source_position` of `encounter_id`
 * fills seat `slot` of this encounter. The bracket's real topology, so a
 * reader can label an unresolved slot ("1st of M3") without inferring the
 * bracket's shape. Absent on a bracket generated before advancement edges
 * were recorded.
 */
export type EncounterSlotSource = Schema<"tournament.EncounterSlotSourceRead">;

/**
 * One live or historical participation of an encounter (`encounter.team`). `id` is the
 * participation id every write addresses — a claim, a report and an admin
 * result all name it, never a slot. `team_id` goes null when the source team
 * is deleted; `name` is the snapshot that outlives it.
 */
export type EncounterTeam = Narrow<Schema<"tournament.EncounterTeamRead">, { team: Team | null }>;

/** A series as a standings row lists it (`Standings.matches_history`). */
export type EncounterSummary = Schema<"tournament.EncounterSummaryRead">;

/**
 * A series as the encounter reads serve it. They answer only for a tournament's series, so `tournament_id` is never
 * null here; a match can name a mix's (`MatchEncounter`). `tournament` is null unless the read asked for it.
 */
export type Encounter = Narrow<
  Schema<"tournament.EncounterRead">,
  {
    tournament_id: number;
    result_status: EncounterResultStatus;
    result_source: EncounterResultSource | null;
    matches: Match[];
    games: EncounterGame[];
    teams: EncounterTeam[];
    tournament: Tournament | null;
    stage: StageSummary | null;
  }
>;

/** The series a match belongs to: a mix's has no tournament. */
export type MatchEncounter = Omit<Encounter, "tournament_id"> & { tournament_id: number | null };

/** One participation's independent report of the finished encounter (`TeamReportRead`). */
export type CaptainReport = Schema<"tournament.TeamReportRead">;

export type ReportBuiltInFieldConfig = Schema<"tournament.ReportBuiltInFieldConfig">;

export type ReportCustomFieldDefinition = Schema<"tournament.ReportCustomFieldDefinition">;

/** Per-tournament configuration of the captain match-report form. */
export type MatchReportForm = Narrow<
  Schema<"tournament.MatchReportFormRead">,
  { built_in_fields: Record<"closeness" | "map_codes" | "comment", ReportBuiltInFieldConfig> }
>;

/**
 * One participation's replay code for one position (`ReplayCodeRead`, from
 * `game_team.replay_code`). The slot is the participation's own.
 */
export type ReplayCode = Schema<"tournament.ReplayCodeRead">;

export interface CaptainReportsResponse {
  reports: CaptainReport[];
  /** Every participation's replay codes, in play order. */
  replay_codes: ReplayCode[];
  form: MatchReportForm;
}

/**
 * Mirrors the backend `DEFAULT_BUILT_IN_FIELDS`. Used while the reports query is
 * in flight so the dialog renders its usual shape instead of flashing empty and
 * then growing fields under the captain's cursor.
 */
export const DEFAULT_MATCH_REPORT_BUILT_INS: MatchReportForm["built_in_fields"] = Object.freeze({
  closeness: Object.freeze({ enabled: true, required: true }),
  map_codes: Object.freeze({ enabled: true, required: false }),
  comment: Object.freeze({ enabled: true, required: false })
});

export type RawSourceStatus = Schema<"tournament.RawSourceStatus">;

/** One seat of a match: the encounter participation, its official result line and its observed whole-match team facts. */
export type MatchParticipant = Schema<"tournament.MatchParticipantRead">;

/** What a parsed log OBSERVED, with every participant (any number, `slot` order). Scores live in `participants`. */
export type Match = Narrow<Schema<"tournament.MatchRead">, { encounter: MatchEncounter | null }>;

/** One native observation of a stat: `workspace_member_id` null is a team fact, `entity_id` null has no entity grain. */
export type NativeFact = Schema<"tournament.NativeFact">;
/** A game's match filed by its id in the game's own records (`stats.match_fetch`), fetched and imported in the background. */
export type MatchImport = Schema<"tournament.MatchImportRead">;
export type MatchImportInput = Schema<"tournament.MatchImportInput">;

export type MatchWithStats = Narrow<Schema<"tournament.MatchReadWithStats">, { encounter: MatchEncounter | null }>;

type EncounterScope = "all" | "my_team";

/** The list's status dimension: `upcoming` is open|pending and not live, server-side. */
export type EncounterStatusFilter = "live" | "upcoming" | "completed" | "open" | "pending";

export interface EncounterFilters {
  tournament_id?: number | null;
  stage_id?: number | null;
  stage_item_id?: number | null;
  best_of?: number | null;
  /** An `EncounterStatusFilter`; typed wide because the admin browser forwards its URL value as is. */
  status?: string | null;
  has_logs?: boolean | null;
  /** In the last positive round of an elimination stage. */
  is_final?: boolean | null;
  /** Completed, and the winning seat stood lower in the standings. */
  is_upset?: boolean | null;
  closeness_min?: number | null;
  closeness_max?: number | null;
  scope?: EncounterScope;
  /** Only series with this player on the roster of a live seat. */
  player_id?: number | null;
  sort?: string | null;
  /** One installed game's encounters; absent is every game. */
  discipline?: string | null;
  /** Without the unplayed series no team is known for yet, or left over in a finished tournament. */
  known_only?: boolean;
}

/** A saved view's filter set (`EncounterFiltersRead`): `sort` is the page's own key, not a column. */
export type EncounterSavedFilters = Schema<"tournament.EncounterFiltersRead">;

export type EncounterSavedView = Schema<"tournament.EncounterSavedViewRead">;

/** `GET /encounters/overview`: the cheap counts, under the same filter params as the list. */
export type EncounterOverview = Narrow<Schema<"tournament.EncounterOverviewRead">, { live: Encounter[] }>;

export type EncounterStageKind = "groups" | "playoffs" | "swiss" | "unassigned";

/**
 * `GET /encounters/insights`: completed encounters only, all time; every rate a fraction 0..1. The wire omits a null
 * field, hence the optional averages.
 */
export type EncounterInsights = Narrow<Schema<"tournament.EncounterInsightsRead">, { closest: Encounter[] }>;
