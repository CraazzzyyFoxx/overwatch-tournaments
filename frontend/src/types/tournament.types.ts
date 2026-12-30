import { Team } from "@/types/team.types";
import { Encounter } from "@/types/encounter.types";
import { DivisionGridVersion } from "@/types/workspace.types";
import type { RosterShape } from "@/lib/roster/shape";
import type { CatalogEntityRef } from "@/types/catalog.types";
import type { TournamentLink } from "@/types/stream.types";
import type { RoleRef } from "@/lib/roster/role-ref";
import type { PersonDisplay } from "@/types/user.types";
import type { Schema } from "@/types/api";
import type { TournamentFlowNode } from "@/types/flow.types";

// ─── Enums ──────────────────────────────────────────────────────────────────

/** The derived tournament status (`shared/core/flow_state.py`); `archived` is the only one an admin sets. */
export type TournamentStatus = "announcement" | "live" | "completed" | "archived";

/**
 * What a surface calls the phase of a tournament: the status, except `registration` / `check_in` while the
 * tournament is `live` only because a registration node is open, and `forming` while it is `live` before any stage
 * has started (`displayStatus`, `lib/tournament/status`).
 */
export type TournamentDisplayStatus = TournamentStatus | "registration" | "check_in" | "forming";

/** The statuses of a stage node (`NODE_TRANSITIONS.stage`). */
export type StageNodeStatus = "draft" | "ready" | "live" | "completed";

export type StageType =
  | "round_robin"
  | "single_elimination"
  | "double_elimination"
  | "swiss"
  | "ffa_league"
  | "individual_swiss";

export type StageItemType = "group" | "bracket_upper" | "bracket_lower" | "single_bracket";

export type StageItemInputType = "final" | "empty";

export type EncounterResultStatus = "none" | "pending_confirmation" | "confirmed" | "disputed";

/** Which writer decided an encounter's standing; only a reopen changes anything but `games`. */
export type EncounterResultSource = "games" | "series_claim" | "admin" | "import";

// ─── Team group ─────────────────────────────────────────────────────────────

/** The group a team played in: a `StageItem` of type `group`, name only. */
export interface TeamGroup {
  id: number;
  name: string;
}

// ─── Stage Model ────────────────────────────────────────────────────────────

export interface StageItemInput {
  id: number;
  stage_item_id: number;
  slot: number;
  input_type: StageItemInputType;
  team_id: number | null;
  /** The flow result row the seat came from; `null` for a hand-seeded team. */
  source_result_id: number | null;
  /** `manual` when an admin seated the team; a `flow` seat is planned anew when the stage's input changes. */
  seat_source: "flow" | "manual";
}

export interface StageItem {
  id: number;
  stage_id: number;
  name: string;
  type: StageItemType;
  order: number;
  inputs: StageItemInput[];
}

/**
 * How a stage orders its seeds: `slot` / `source` keep the manual / input order, `cross` and `snake` regroup the input
 * by the group each row came from.
 */
export type SeedRanking = "slot" | "source" | "avg_sr" | "total_sr" | "random" | "cross" | "snake";

/** How an `individual_swiss` round forms its lobbies. */
export type StagePairingMode = "score" | "balance";

/**
 * A stage's series lengths. Precedence: `final` (an elimination stage's last
 * round) -> `by_round[round]` -> `default`. `by_round` keys are round numbers;
 * lower-bracket rounds are negative.
 *
 * Swiss only, over all of the above: `swiss_qualify` is a match where a team is
 * one win from `swiss_qualify_wins`, `swiss_eliminate` one where a team is one
 * loss from `swiss_eliminate_losses`; when both apply the longer one is played.
 * `null` = the regular rule. The server decides which matches they are.
 */
export interface StageBestOfConfig {
  default: number;
  by_round: Record<string, number>;
  final: number | null;
  swiss_qualify: number | null;
  swiss_eliminate: number | null;
}

/** One column a stage's games record per team. Mirrors `FfaColumn` of
 *  `ffa.types.ts`, which imports FROM this module — spelled out here rather
 *  than imported back. */
interface StageScoringColumn {
  key: string;
  label: string;
  public: boolean;
  better: "higher" | "lower";
}

/** `wins` is a Bo-N series, `points` a lobby scored by the organizer's columns. */
type StageScoringPreset = "wins" | "points";

/**
 * How a stage scores (backend `StageScoring`). `win`/`draw`/`loss` are what one
 * encounter's result pays in the stage table (`null` = the tournament's points);
 * the rest is the `scoring_rule` every encounter of the stage is played and
 * ranked by. Every rule field is nullable and means "the preset's default".
 */
interface StageScoring {
  win: number | null;
  draw: number | null;
  loss: number | null;
  /** `null` = `points` for an ffa_league stage, `wins` everywhere else. */
  preset: StageScoringPreset | null;
  /** What is entered per game, in table order; `null` = the preset's columns. */
  columns: StageScoringColumn[] | null;
  /** What place `i + 1` is worth; a shorter list scores the tail at zero. */
  placement_points: number[] | null;
  /** The expression a game's points are computed with, over the column keys
   *  plus `place`, `place_pts` and the lobby size (teams); `null` = the preset's. */
  formula: string | null;
}

/** The rules a stage is played and ranked by. */
export interface StageRegulation {
  /** `null` = the preset the stage type picks. */
  ranking_preset: string | null;
  /** `null` = the preset's order. */
  tiebreak_order: string[] | null;
  scoring: StageScoring;
  /** `null` = a bye pays the win points. */
  swiss_bye_points: number | null;
  /** Swiss: match wins + byes that qualify a team and stop pairing it; `null` = off. */
  swiss_qualify_wins: number | null;
  /** Swiss: losses that eliminate a team and stop pairing it; `null` = off. */
  swiss_eliminate_losses: number | null;
  de_grand_final_type: "no_reset" | "with_reset";
  third_place_match?: boolean;
  seed_ranking: SeedRanking;
  best_of: StageBestOfConfig;
}

export interface StageSummary extends StageRegulation {
  id: number;
  tournament_id: number;
  name: string;
  description: string | null;
  stage_type: StageType;
  max_rounds: number;
  order: number;
  /** The stage's flow node: `POST /admin/flow-nodes/{node_id}/transition` moves it. */
  node_id: number;
  /** The node's status is the stage's lifecycle (`draft → ready → live → completed`). */
  status: StageNodeStatus;
  is_published: boolean;
  /** An organizer-drawn bracket template replaces the generated shape. */
  has_custom_bracket: boolean;
  challonge_id: number | null;
  challonge_slug: string | null;
  /** `individual_swiss` only; `null` on every other stage type. */
  pairing_mode: StagePairingMode | null;
  playoff_team_count: number | null;
  /** Rank a player gains per won / loses per lost encounter; 0 = off. */
  rank_win_delta: number | null;
  rank_loss_delta: number | null;
  /** Planned start per round (ISO instant), stamped on the round's matches when they are generated. */
  round_schedule?: Record<string, string>;
}

/** One player's row of an `individual_swiss` stage's personal table. */
export type PlayerStanding = Schema<"tournament.PlayerStandingRead">;

/** One round of an `individual_swiss` stage: its lobbies, each team with its roster snapshot. */
export type IndividualRound = Schema<"tournament.IndividualRoundRead">;

export interface Stage extends StageSummary {
  items: StageItem[];
}

// ─── Tournament ─────────────────────────────────────────────────────────────

export type PrizeCurrency = "RUB" | "USD" | "EUR" | "KZT" | "BYN" | "UAH";

/** What a place, or each place of a range, wins: money, a described prize or both. Reads omit an empty field. */
export interface PrizePlace {
  place_from: number;
  place_to: number;
  /** Whole currency units. */
  amount?: number | null;
  text?: string | null;
}

export interface PrizePool {
  currency: PrizeCurrency;
  /** The announced total, not the sum of `places`; absent for a pool of described prizes only. */
  amount?: number | null;
  /** In place order, without overlaps. */
  places: PrizePlace[];
}

export interface TournamentSponsor {
  id: number;
  tournament_id: number;
  name: string;
  /** What the sponsor is to the tournament, in the organizer's words. */
  label?: string | null;
  url?: string | null;
  logo_url?: string | null;
  sort_order: number;
}

export interface Tournament {
  id: number;
  created_at: Date;
  updated_at: Date | null;
  workspace_id: number;
  name: string;
  // Public-URL identity (`/tournaments/{slug}`); see lib/tournament/url.ts.
  slug: string;
  start_date: Date;
  end_date: Date;
  description: string | null;
  /**
   * Organizer-published regulations, Markdown. `null` means BOTH "nothing
   * published" and "this read did not opt into the `rules` entity" — only the
   * public tournament shell read (`getPublicOverview`) and the admin read ask
   * for it, because a multi-page document has no business riding in every
   * nested tournament of an encounter list.
   */
  rules: string | null;
  challonge_id: number | null;
  challonge_slug: string | null;
  is_finished: boolean;
  is_hidden: boolean;
  status: TournamentStatus;
  auto_transitions_enabled: boolean;
  /**
   * Posts registration/check-in/match-time announcements to the workspace's
   * Discord notification channel.
   */
  discord_broadcasts_enabled: boolean;
  /**
   * Sends this tournament's personal notifications to players' Discord DMs.
   * The in-app inbox gets them either way.
   */
  discord_dms_enabled: boolean;
  /**
   * Owner policy: an uploaded match log may become the official result of a
   * game that has none yet. Off unless an organizer turned it on.
   */
  logs_official: boolean;
  /**
   * Seconds participants' POV streams run behind the match (0..900; the delay
   * the rules require). Shifts the timestamps of their past broadcasts.
   */
  pov_stream_delay_s: number;

  stages: StageSummary[];
  participants_count: number | null;
  registrations_count: number | null;
  teams_count: number | null;
  division_grid_version_id: number | null;
  division_grid_version: DivisionGridVersion | null;
  discipline: string;
  /** Game identity provider resolved by the tournament's discipline. */
  identity_provider: string;
  /** Resolved shape. `null` when the read did not opt into the entity. */
  roster_shape: RosterShape | null;
  /**
   * `true` while a draft session is in flight, i.e. while the write-path guard
   * would reject a roster-shape change. `null` on reads that did not opt in.
   */
  roster_locked_by_draft: boolean | null;
  /**
   * Active external links (Discord, VODs, bracket, rules), already ordered by
   * the backend. Optional rather than `| null`: the `links` entity is opt-in, so
   * the key is ABSENT on every read that did not ask for it — including
   * responses still sitting in a client cache from before this field existed.
   */
  links?: TournamentLink[];
  /** Opt-in (`sponsors`), in organizer order; absent on a read that did not ask. */
  sponsors?: TournamentSponsor[];
  /** Opt-in (`prize_pool`); absent when there is none or the read did not ask. */
  prize_pool?: PrizePool | null;
  /**
   * The registration, formation, stage and leaderboard nodes with their status and schedule. Opt-in (`flow_nodes`),
   * absent on a read that did not ask; read through `nodesOfKind` (`lib/tournament/flow-nodes`).
   */
  flow_nodes?: TournamentFlowNode[];
  /** Opt-in (`player_stats`) on list reads: the statistics page has a list of MVPs. */
  has_player_stats?: boolean | null;
  /** Wide banner for the tournament hero. Uploaded separately from the
   * settings PATCH (see `adminService.uploadTournamentImage`). */
  cover_image_url: string | null;
  /** Square-ish mark shown beside the tournament name. */
  logo_url: string | null;
}

/** Which of a tournament's two images an upload/delete targets. */
export type TournamentImageSlot = "cover" | "logo";

/**
 * Counts behind the public tournaments filter bar. Each group is counted with
 * the OTHER filters applied but its own dimension released, so a chip shows
 * how many rows selecting it would yield rather than how many it yields now.
 * `total`/`live` ignore every filter — they are the unfiltered headline.
 */
export interface TournamentFacets {
  total: number;
  /** Tournaments with a stage node `live`: "matches happening right now". */
  live: number;
  /** Tournaments with a registration node `open` or in `check_in`: the "Registration" chip. */
  registration_open: number;
  /** `live` tournaments that do more than sign players up: the "Live" chip. */
  underway: number;
  by_status: Record<TournamentStatus, number>;
}

// ─── Shared pick-ban vocabulary ─────────────────────────────────────────────

type MapVetoSessionStatus = "active" | "completed" | "cancelled";
type VetoSeedSource = "bracket_slot" | "standings" | "fallback_first_slot" | "admin";

/**
 * Reason the room has no session yet (state responses with `session: null`).
 *
 * `slot_count_mismatch` (the bracket wants more maps than the pool can give)
 * and `slot_underfilled` (a slot in play has fewer than two candidates) both
 * describe a config that exists but disagrees with the bracket, so they must
 * not share the `not_configured` copy.
 */
export type VetoUnavailableReason =
  | "not_configured"
  | "teams_unknown"
  | "slot_count_mismatch"
  | "slot_underfilled"
  | "not_ready"
  /** Hero bans only: this round's map has not been picked yet, and heroes are
   * banned for a known map. Resolves on its own as the map phase progresses. */
  | "waiting_map"
  /** The bracket exists but its stage has not been activated yet — an
   * organizer preview, not a live match. Resolves once the organizer
   * activates the stage (`Stage.is_published`). */
  | "bracket_preview";

/**
 * Which pool shape a pick-ban config uses. Mirrors the backend `MapVetoMode`.
 * `progressive` is one shared map pool played a map at a time: each map is
 * picked after the previous game, and played maps drop out.
 */
export type MapVetoMode = "pool" | "slots" | "progressive";

export interface Standings {
  id: number;
  tournament_id: number;
  team_id: number;
  stage_id: number | null;
  stage_item_id: number | null;
  position: number;
  overall_position: number;
  matches: number;
  win: number;
  draw: number;
  lose: number;
  points: number;
  /** The TRIMMED (median) Buchholz; `null` also marks a playoff row. */
  buchholz: number | null;
  /** Every opponent's points, nothing trimmed — a later, separate tiebreaker. */
  full_buchholz: number | null;
  /** Position of this row's tie-cluster head. Rows sharing a value were equal
   *  on every configured tiebreaker; their order was assigned, not earned. */
  tie_group: number | null;
  /** The organizer pinned this row's `position`; it holds through any later
   *  result or recalculation. A pinned row is never part of a `tie_group`. */
  is_pinned: boolean;
  /** A Swiss threshold's verdict, computed by the server (it counts byes, which
   *  `win` does not); `null` = undecided or no threshold. Never derive it here. */
  swiss_status: "qualified" | "eliminated" | null;
  /** The Swiss rounds this team sat out, ascending; empty outside a Swiss stage. */
  bye_rounds?: number[];
  tb: number | null;
  score_differential: number | null;
  ranking_context: Record<string, string | number | null> | null;
  tb_metrics: Record<string, number | null> | null;
  /** Cumulative points by closed round for team Swiss with Progressive Score enabled. */
  progressive_rounds?: Record<string, number> | null;
  source_rule_profile: string | null;
  tiebreak_order: string[] | null;

  team: Team | null;
  tournament: Tournament | null;
  stage: Stage | null;
  stage_item: StageItem | null;
  matches_history: Encounter[];
}

/** The stats `GET /tournaments/{id}/player-stats` ranks: per-map averages over the tournament's logged maps. */
export type TournamentPlayerStatKey =
  | "impact_rank"
  | "kda"
  | "eliminations"
  | "deaths"
  | "assists"
  | "hero_damage_dealt"
  | "damage_delta";

/** `GET /tournaments/{id}/player-stats`: every player's value and rank (1 = best) per stat they have data for. */
export type TournamentPlayerStatsResponse = Schema<"stats.TournamentPlayerStats">;
/** Who a ranked player was in the tournament: the team they played for and its place, their division and characters. */
export type TournamentPlayerContext = Pick<
  Schema<"stats.TournamentPlayerStatsRow">,
  "team" | "placement" | "division" | "character_ids"
>;

/** One player killing four or more different opponents of one round within 12 seconds. */
export interface TournamentMoment {
  match_id: number;
  encounter_id: number;
  /** The map's position in the series, from 1; `null` for a match bound to no game. */
  map_index: number | null;
  round: number;
  /** Match time of the first kill, seconds. */
  t: number;
  /** From the first kill to the last. */
  duration_s: number;
  kills: number;
  player: { user_id: number; display: PersonDisplay };
  /** `id` is the tournament team; `null` for a seat without one (an individual Swiss lobby). */
  team: { id: number | null; name: string };
  opponent: { id: number | null; name: string };
  character: CatalogEntityRef | null;
  map: CatalogEntityRef;
}

/** `GET /tournaments/{id}/moments`: best first. */
export interface TournamentMomentsResponse {
  moments: TournamentMoment[];
}

/** `GET /tournaments/{id}/pick-ban/outcomes`: every public hero ban and every struck or chosen map. */
export type PickBanOutcomesResponse = Schema<"tournament.TournamentPickBanOutcomes">;

// ─── Generic pick-ban engine (map + hero), ruleset v2 ───────────────────────
//
// Mirrors backend `PickBanSession`/`PickBanEntry`/`PickBanSubmission` and the
// state builder. Design + semantics: docs/plans/2026-09-28-pick-ban-constructor.md.

export type PickBanKind = "map" | "hero";
export type PickBanAction = "ban" | "pick" | "protect" | "side_pick";
/** `assign` is a mix room's (spec §11.6): a captain gives each player one of the team's picked heroes. */
export type PickBanStepAction = PickBanAction | "decider" | "assign";
/** What a viewer may answer the current step with: an act's, or a mix captain's assignment (answered by submit). */
export type PickBanAllowedAction = PickBanAction | "assign";
/**
 * Who answers a mix's member pick: the team's next player in pick order, every player at once, or (`any`) whichever
 * teammate still without a hero the picker names -- bound to the first of them until then.
 */
export type PickBanMemberMode = "next" | "each" | "any";

/** One seated player of a mix match (`encounter.team_member`), in pick order. */
export interface PickBanMember {
  id: number;
  encounter_team_id: number;
  /** The lineup snapshot's name: what the room's lineup seats are matched on. */
  name: string;
  /** How the room shows the player: their name in the match's game; `null` falls back to `name`. */
  display: PersonDisplay | null;
  /** The workspace member in this seat: ties it to the lineup seat and the viewer. */
  workspace_member_id?: number;
}
export type PickBanEntryStatus = "available" | "picked" | "banned" | "protected";

/** Who performed a board action: `team` names a participation, the rest are the engine, an organizer or a tiebreak. */
type PickBanActorKind = "team" | "decider" | "admin" | "system";

export interface PickBanEntry {
  id: number;
  item_id: number;
  round: number | null;
  order: number;
  action_index: number | null;
  picked_by_kind: PickBanActorKind | null;
  /** The participation (`EncounterTeam.id`) that picked; set exactly when `picked_by_kind` is `team`. */
  picked_by_team_id: number | null;
  /** Whose hero a pick is (a mix player's seat, `PickBanMember.id`); null otherwise. */
  picked_for_member_id: number | null;
  protected_by_kind: PickBanActorKind | null;
  protected_by_team_id: number | null;
  status: PickBanEntryStatus;
  /** Set when this entry is an active ban carried over from an earlier round
   * (the ban's `lifetime` still covers this map). Fixed: never undone here. */
  carried_from_round: number | null;
}

// ─── Ruleset (the constructor's document) ───────────────────────────────────

/** Achievements-style condition tree: `{}` is "always true". */
export type PickBanCondition =
  | Record<string, never>
  | { AND: PickBanCondition[] }
  | { OR: PickBanCondition[] }
  | { NOT: PickBanCondition }
  | { type: string; params: Record<string, unknown> };

export interface PickBanConstraint {
  type: string;
  params: Record<string, unknown>;
}

/**
 * Who takes a step, before the encounter is known: `slot:<n>` names a seat of
 * the card, `side:<code>` the participation that chose that side in an earlier
 * `side_pick` of the round.
 */
export type PickBanActors =
  | "first"
  | "second"
  | "both"
  | "winner_prev"
  | "loser_prev"
  | "system"
  | `slot:${number}`
  | `side:${string}`;
export type PickBanTimeoutPolicy = "random_fill" | "lock_draft" | "wait";
type PickBanStepTarget = "opponent_player";
export type PickBanGenerator = "bracket" | "slot_veto";

interface PickBanDisputeRule {
  enabled: boolean;
  /** How many times a revealed step may be reopened. */
  max: number;
}

export interface PickBanRulesetStep {
  id: string;
  action: PickBanStepAction;
  actors: PickBanActors;
  /** Items per acting side. */
  count: number;
  /** Items required to lock; null = `count`. */
  min: number | null;
  /** Drafts stay private until every acting side locked. */
  blind: boolean;
  target: PickBanStepTarget | null;
  /** Ban only: maps the ban stays active (1 = this map only); null = rest of series. */
  lifetime: number | null;
  /** null = inherit `PickBanRuleset.timer_seconds`. */
  timer_seconds: number | null;
  /** null = inherit `PickBanRuleset.on_timeout`. */
  on_timeout: PickBanTimeoutPolicy | null;
  dispute: PickBanDisputeRule;
  eligible: PickBanCondition;
  constraints: PickBanConstraint[];
  /** A mix room's member pick; absent/null = the team picks. */
  member?: PickBanMemberMode | null;
  /** Only the team's captain (or a host) answers this member pick, for any teammate. Sent only when set. */
  captains_only?: boolean;
}

export interface PickBanRulesetPhase {
  id: string;
  name: string | null;
  when: PickBanCondition;
  pool_filter: PickBanCondition;
  /** Map kind only; when set, `steps` is empty. */
  generator: PickBanGenerator | null;
  steps: PickBanRulesetStep[];
  /** Hero kind only: the heroes the map is played with. Sent only when set; such a map may have no steps. */
  playable?: number[];
}

export interface PickBanRuleset {
  version: 2;
  timer_seconds: number | null;
  on_timeout: PickBanTimeoutPolicy;
  phases: PickBanRulesetPhase[];
}

/** One step as the session resolved it for a concrete round (`resolved_sequence_json`). */
export interface PickBanResolvedStep {
  index: number;
  round: number | null;
  phase_id: string;
  step_id: string;
  action: PickBanStepAction;
  /** Participation ids in acting order; `[null]` for an engine-resolved step, `[]` while a `side:<code>` actor waits on its side pick. */
  actors: (number | null)[];
  /** The ruleset token the actors were resolved from; `null` for a step bound at round-open. */
  actors_token: string | null;
  count: number;
  min: number;
  blind: boolean;
  target: PickBanStepTarget | null;
  lifetime: number | null;
  timer_seconds: number | null;
  on_timeout: PickBanTimeoutPolicy;
  dispute: PickBanDisputeRule;
  eligible: PickBanCondition;
  constraints: PickBanConstraint[];
  /** A mix room's member pick. Like `member_seats`, sent only when set: absent on a team step. */
  member?: PickBanMemberMode | null;
  /** `[participation, member seat]` per player a member step owes an answer from, in pick order. */
  member_seats?: [number, number][];
  /** Only the team's captain (or a host) answers this member pick, for any teammate. Sent only when set. */
  captains_only?: boolean;
}

export interface PickBanSubmissionItem {
  item_id: number;
  target_player_id: number | null;
  /** An assignment's item: the player (`PickBanMember.id`) this hero is given to. */
  member_id?: number | null;
}

type PickBanSubmissionState = "draft" | "locked" | "revealed";

/** A submission the viewer may see: revealed ones, any of an open step, and the viewer's own drafts. */
export interface PickBanSubmission {
  step_index: number;
  /** The participation that authored it. */
  encounter_team_id: number;
  /** The player a member step's answer is for; null for a team step. */
  team_member_id: number | null;
  attempt: number;
  state: PickBanSubmissionState;
  items: PickBanSubmissionItem[];
}

/** An opponent roster player a target step bans "for". */
export interface PickBanTarget {
  player_id: number;
  /** The name this game's surfaces show for the roster player; `name` (the roster snapshot) is not on the wire. */
  display: PersonDisplay;
  role: RoleRef | null;
  is_substitution: boolean;
  /** Resolved against the tournament's grid, like `Player.division`; `null` when unranked. */
  division: number | null;
}

export interface PickBanStepProgress {
  locked: boolean;
  /** Item count, reported even while the draft itself is hidden. */
  filled: number;
}

export interface PickBanEligible {
  item_ids: number[];
  /** Keyed by `PickBanTarget.player_id` when the step has a target. */
  by_target: Record<string, number[]> | null;
}

export interface PickBanDisputeState {
  /** Whether the VIEWER may reopen `step_index` right now. */
  available: boolean;
  step_index: number | null;
  attempts_used: number;
  max: number;
}

export interface PickBanSession {
  id: number;
  kind: PickBanKind;
  status: MapVetoSessionStatus;
  /** The participation (`EncounterTeam.id`) that opens the round in play. */
  first_team_id: number | null;
  /** True once a result-dependent rotation needs `elect_opener` to proceed. */
  awaiting_choice: boolean;
  /** Only this participation, the loser of the round that triggered `awaiting_choice`, may `elect_opener`. */
  pending_chooser_team_id: number | null;
  seed_source: VetoSeedSource;
  /**
   * The reserve item each in-play slot named, snapshotted when the session
   * was created — same string-keyed-by-position contract as
   * `EncounterVetoSession.slot_reserves`. Always null for `kind: "hero"`
   * (no reserve concept there); read via `pickBanReserveMap`.
   */
  slot_reserves: Record<string, number> | null;
  started_at: string | null;
  current_step_started_at: string | null;
  /**
   * When an organizer put the session on hold. While set there is no
   * `step_deadline`, no countdown and no captain write is accepted — the open
   * step keeps whatever time it had left until it is resumed.
   */
  paused_at: string | null;
}

/**
 * Where one game (one position of the series) stands. `planned` is a position
 * whose map is not named yet; `awaiting_result` has a map and no accepted
 * score; `disputed` holds two claims that clash; `confirmed` carries the
 * accepted score, and only the admin correction command may change it.
 */
export type EncounterGameState =
  "planned" | "awaiting_result" | "disputed" | "confirmed" | "cancelled";

/** Who put the accepted score on a game. A Match score is never one of them. */
type GameResultSource = "captain_agreement" | "admin" | "admin_log";

/**
 * One participation's accepted numbers and side in one game (`EncounterGameTeamRead`).
 * A game's lines are one per participation seated in it.
 */
interface EncounterGameTeam {
  encounter_team_id: number;
  /** The game's raw score (map rounds); null for a game that has none. */
  score: number | null;
  placement: number | null;
  /** The stage's own columns for this participation; an absent key reads 0. */
  column_values: Record<string, number>;
  /** Discipline side code; null when the discipline has no sides. */
  starting_side: string | null;
  replay_code: string | null;
}

/**
 * One position of the series, as the encounter's own result authority sees it.
 * `position` is 1-based in play order — a series may play the same map twice,
 * so the position, never `map_id`, is what identifies a game.
 */
export interface EncounterGame {
  id: number;
  position: number;
  map_id: number | null;
  state: EncounterGameState;
  result_source: GameResultSource | null;
  result_version: number;
  confirmed_at: string | null;
  /** One line per participation seated in this game. */
  teams: EncounterGameTeam[];
}

/** One participation's numbers inside the room's game payload. */
interface PickBanGameResult {
  encounter_team_id: number;
  score: number | null;
  placement: number | null;
  column_values: Record<string, number>;
}

/** One participation's independent claim of ONE game's numbers. */
export interface PickBanGameClaim {
  claimant_team_id: number;
  /** The `game.result_version` the claim was made against. */
  basis_version: number;
  results: PickBanGameResult[];
}

/**
 * A game as the pick-ban room serves it (`EncounterGameService.serialize`):
 * the same position and state as `EncounterGame`, with the accepted numbers
 * under `results` (one line per seated participation, score null until the
 * game has an accepted result) and every filed claim under `claims`.
 */
export interface PickBanGame {
  id: number;
  position: number;
  map_id: number | null;
  state: EncounterGameState;
  result_source: GameResultSource | null;
  result_version: number;
  confirmed_at: string | null;
  results: PickBanGameResult[];
  /** One per claimant, by participation id; empty until somebody claims. */
  claims: PickBanGameClaim[];
}

/**
 * What the confirmed games add up to, per participation (keyed by
 * `EncounterTeam.id`, as a string): `ended` once the encounter's rule is
 * settled on them, `games` how many positions reached a result.
 */
interface PickBanSeries {
  ended: boolean;
  games: number;
  totals: Record<string, number>;
  wins: Record<string, number>;
  placements: Record<string, number>;
}

/** What one game's sides stand at, for a discipline that has any (both kinds' states carry it). */
export interface PickBanStartingSides {
  game_id: number;
  /** The game's series position — the round its side step belongs to. */
  position: number;
  /** `EncounterTeam.id` (string) -> side code. */
  sides: Record<string, string | null>;
}

/**
 * What both captains could agree to take back right now (`undo_state`): the
 * latest step with an applied captain item, plus every later step (a decider
 * resolved off its back, drafts of the step after it).
 *
 * `item_ids` empty means nothing is undoable — the only signal needed to decide
 * whether the affordance exists.
 */
export interface PickBanUndo {
  /** The participation that already asked; null while nobody has, or once it landed. */
  requested_by_team_id: number | null;
  /** The resolved step the undo reopens. */
  step_index: number | null;
  /** Everything the undo reverts, in the order it was applied. */
  item_ids: number[];
  /** The reopened step's action. */
  action: PickBanAction | null;
  /** The step's single acting participation; null for a multi-actor step. */
  encounter_team_id: number | null;
}

/** A map of the series only these heroes are played on. */
export interface PickBanPlayableHeroes {
  /** Which map of the series this is, 1-based. */
  round: number;
  item_ids: number[];
  /** Whether the captains still ban on it. */
  bans: boolean;
}

export interface PickBanState {
  session: PickBanSession | null;
  /** Set only when `session` is null — same contract as `EncounterMapPoolState.reason`. */
  reason?: VetoUnavailableReason;
  /** Whether each participation's captain has confirmed readiness to begin the
   * encounter's pre-game phase, keyed by `EncounterTeam.id` (as a string) — set
   * regardless of `session`, so the room can render "waiting for the other
   * captain" even before a session exists. */
  readiness: Record<string, boolean>;
  sequence: PickBanResolvedStep[];
  pool: PickBanEntry[];
  /** Visible submissions: revealed ones, any of an open step, the viewer's own drafts. */
  submissions: PickBanSubmission[];
  /** The participation the viewer captains, or null for a spectator. */
  viewer_team_id: number | null;
  viewer_can_act: boolean;
  allowed_actions: PickBanAllowedAction[];
  current_step_index: number | null;
  current_step: PickBanResolvedStep | null;
  expected_action: PickBanStepAction | null;
  /** Participations of the current step that have not locked yet. */
  acting_team_ids: number[];
  /** A mix room's seated players in pick order; empty elsewhere. */
  members: PickBanMember[];
  /** Players who still owe the current member step a hero. */
  acting_member_ids: number[];
  /** Of those, whom the viewer may pick for: themselves first, then -- as captain -- teammates. */
  viewer_member_ids: number[];
  /** Per player (`PickBanMember.id` as a string): the heroes they may take now, Fearless applied. */
  member_eligible: Record<string, number[]> | null;
  /** Per participation (`EncounterTeam.id` as a string) of the current step; null when no step is in play. */
  step_progress: Record<string, PickBanStepProgress> | null;
  /** ISO deadline of the current step's timer; null = no timer. */
  step_deadline: string | null;
  current_round: number | null;
  is_complete: boolean;
  /** What the VIEWER may choose on the current step; null when they cannot act. */
  eligible: PickBanEligible | null;
  /** Why the viewer's current draft cannot be locked yet; empty = lockable. */
  draft_issues: string[];
  /** Roster players per participation (`EncounterTeam.id` as a string) when any
   * resolved step targets a player — the players the OTHER participations ban for. */
  targets: Record<string, PickBanTarget[]> | null;
  /** The discipline's side codes in the order a `side_pick` indexes them; empty when it has none. */
  sides: string[];
  /**
   * The maps not every hero is played on, `kind: "hero"` only. The organizer's current rules until the map veto
   * opens, the room's own copy of them from then on.
   */
  playable?: PickBanPlayableHeroes[];
  dispute: PickBanDisputeState;
  /**
   * One entry per position of the series, `kind: "map"` only (a hero session
   * has no results of its own). Drives the loop's third phase: a map is
   * picked, its heroes are banned, then it is played and BOTH captains report
   * it against its GAME — and that confirmation is what opens the next map's
   * bans.
   */
  games?: PickBanGame[];
  /** What the confirmed games add up to so far. */
  series?: PickBanSeries;
  /** One entry per game that has a side set; absent on the no-session state. */
  starting_sides?: PickBanStartingSides[];
  undo: PickBanUndo;
}

/** Only `"higher_seed"` exists today; kept as a union (not a literal) since
 * the backend models it as an extensible enum. */
type PickBanFirstPickRule = "higher_seed";
/**
 * Wider than the legacy veto config's `FirstBanRotation` (`fixed`|`alternate`
 * only, backed by its own narrower `tournament.firstbanrotation` PG enum) —
 * `PickBanConfig.first_ban_rotation` is backed by a separate
 * `tournament.pickbanrotation` PG enum that also carries the
 * result-dependent rotations the elect_opener flow needs.
 */
export type PickBanFirstBanRotation =
  "fixed" | "alternate" | "result_winner_first" | "result_loser_first" | "result_loser_choice";

/** One slot of a slot-mode `PickBanConfig`, as the admin CRUD serializer returns it. */
interface PickBanConfigSlot {
  position: number;
  reserve_item_id: number | null;
  candidates: number[];
}

export interface PickBanConfig {
  id: number;
  tournament_id: number;
  kind: PickBanKind;
  stage_id: number | null;
  round: number | null;
  /** The round's third-place match, configured apart from the final it shares a round with. */
  third_place: boolean;
  /** The stage's format when a round's rules were last saved: in another format the number is another match. */
  stage_type: StageType | null;
  mode: MapVetoMode;
  first_pick_rule: PickBanFirstPickRule;
  first_ban_rotation: PickBanFirstBanRotation;
  ruleset: PickBanRuleset;
  item_ids: number[];
  slots: PickBanConfigSlot[];
}

export interface PickBanConfigUpsertInput {
  kind: PickBanKind;
  stage_id?: number | null;
  round?: number | null;
  third_place?: boolean;
  mode: MapVetoMode;
  first_pick_rule?: PickBanFirstPickRule;
  first_ban_rotation?: PickBanFirstBanRotation;
  ruleset: PickBanRuleset;
  item_ids?: number[];
  slots?: { candidates: number[]; reserve_item_id?: number | null }[];
}

// ─── Constructor catalog / validation / preview ─────────────────────────────

export type PickBanConditionContext = "round" | "item" | "pool";

export interface PickBanParamSpec {
  name: string;
  kind: "enum" | "int" | "bool" | "item_list" | "group_list" | "group";
  required: boolean;
  values: string[] | null;
  min: number | null;
  max: number | null;
  nullable: boolean;
}

export interface PickBanLeafSpec {
  type: string;
  contexts: PickBanConditionContext[];
  kinds: PickBanKind[];
  params: PickBanParamSpec[];
  /** Only valid in a step that has a `target`. */
  requires_target: boolean;
  /** Reads the acting side (`self`/`opponent`): not usable in a pool filter. */
  relative: boolean;
}

interface PickBanConstraintSpec {
  type: string;
  params: PickBanParamSpec[];
  requires_target: boolean;
}

export interface PickBanPreset {
  id: string;
  kind: PickBanKind;
  modes: MapVetoMode[];
  ruleset: PickBanRuleset;
  /**
   * The `first_ban_rotation` the module's preset needs, outside the ruleset document. `null`: the preset leaves
   * the organizer's rotation alone.
   */
  first_ban_rotation: PickBanFirstBanRotation | null;
  /** A pickup mix may play it: a hero preset that bans no player on map 1 of a Bo1 (server-computed, spec §8.1). */
  mix_eligible: boolean;
  /** Its players pick heroes themselves, which only a pickup mix can run: a tournament refuses these rules. */
  mix_only: boolean;
}

/** One discipline's constructor vocabulary: groups and presets are that game's, never another's. */
export interface PickBanRulesCatalog {
  leaves: PickBanLeafSpec[];
  constraints: PickBanConstraintSpec[];
  groups: { hero: string[]; map: string[] };
  presets: PickBanPreset[];
}

export interface PickBanRulesIssue {
  /** JSON-ish path, e.g. `phases[1].steps[0].count`. */
  path: string;
  code: string;
  severity: "error" | "warning";
  message: string;
}

export interface PickBanRulesValidation {
  valid: boolean;
  issues: PickBanRulesIssue[];
}

/** Another tournament of the same workspace and game whose rules may be copied, newest first. */
export interface PickBanRulesSource {
  tournament_id: number;
  name: string;
  start_date: string | null;
}

/** All of a tournament's pre-game rules, read and saved as one document. */
export interface PickBanRulesDocument {
  configs: PickBanConfig[];
  /** Fingerprint of `configs`: a save names the one it was read with and is refused (409) once it moved. */
  revision: string;
  sources: PickBanRulesSource[];
}

/** One round the tournament plays: the scope a pre-game room opens at, and for how many maps. */
export interface PickBanRound {
  stage_id: number;
  round: number;
  third_place: boolean;
  best_of: number;
}

/** A side of an example or trial match by its slot: 1 is the higher seed. Also its `encounter_team_id` in the states. */
export type PickBanTrialTeam = 1 | 2;

/** One answer in a trial match. The server keeps none: it replays the whole list every time. */
export type PickBanTrialMove =
  | {
      type: "act";
      kind: PickBanKind;
      team: PickBanTrialTeam;
      item_id: number;
      target_player_id?: number | null;
    }
  | {
      type: "submit";
      kind: PickBanKind;
      team: PickBanTrialTeam;
      items: PickBanSubmissionItem[];
      lock: boolean;
    }
  | { type: "elect_opener"; kind: PickBanKind; first_team: PickBanTrialTeam }
  | { type: "result"; winner: PickBanTrialTeam };

interface PickBanTrialInput {
  round: PickBanRound;
  /** Who wins each map of a played-out match; past the list the sides alternate, slot 1 first. */
  winners: PickBanTrialTeam[];
  /** The same seed and rules give the same example match. */
  seed: number;
  /** `null` plays the match out; a list stops at the first answer a captain owes. */
  moves: PickBanTrialMove[] | null;
}

export interface PickBanRulesPreviewInput {
  /** The whole draft, exactly as a save would send it. */
  configs: PickBanConfigUpsertInput[];
  /** The rounds to look for problems in. */
  rounds: PickBanRound[];
  trial: PickBanTrialInput | null;
}

/**
 * Why a round's room would not open, or would stop midway.
 *
 * - `not_configured`: no map rules reach the round;
 * - `maps_missing`: a map of the series has fewer than two maps to ban from (`have`);
 * - `maps_short`: the pool has fewer maps than the series plays (`have`);
 * - `modes_short`: a mode may not repeat and the pool has fewer modes than the series has maps (`have`);
 * - `maps_banned_out`: bans of earlier maps can leave nothing to ban from;
 * - `no_maps_left`: hand-built rules run out of maps;
 * - `ruleset_invalid`: the engine refuses the rules.
 */
type PickBanProblemCode =
  | "not_configured"
  | "maps_missing"
  | "maps_short"
  | "modes_short"
  | "maps_banned_out"
  | "no_maps_left"
  | "ruleset_invalid";

export interface PickBanProblem {
  code: PickBanProblemCode;
  kind: PickBanKind;
  stage_id: number | null;
  round: number | null;
  third_place: boolean;
  /** The map of the series it happens on, 1-based; null when it is the whole round's. */
  map: number | null;
  have: number | null;
}

export interface PickBanTrial {
  /** Both rooms as a captain's screen reads them; the participations are the slots 1 and 2. */
  map: PickBanState;
  hero: PickBanState;
  /** Where the match cannot go on. */
  dead_end: PickBanProblem | null;
}

export interface PickBanRulesPreview {
  problems: PickBanProblem[];
  trial: PickBanTrial | null;
}

/** The title odds: rows only while `live` or `finished`. */
export type TournamentOdds = Omit<Schema<"tournament.TournamentOdds">, "state"> & {
  state: "none" | "hidden" | "waiting" | "live" | "finished";
};

// ─── Predictions ────────────────────────────────────────────────────────────

/** The podium prediction round of a tournament: its state, the viewer's own picks and, once theirs to see, the shares. */
export type TournamentPredictions = Omit<
  Schema<"tournament.TournamentPredictions">,
  "state" | "second"
> & {
  state: "unavailable" | "open" | "closed" | "finished";
  second: SecondPredictions | null;
};

/** The separate round between the group and the playoff, on the playoff's teams; `expected` until they are known. */
export type SecondPredictions = Omit<Schema<"tournament.SecondPredictions">, "state"> & {
  state: "expected" | "open" | "closed" | "finished";
};

export type TournamentPredictionRow = Schema<"tournament.TournamentPredictionRow">;

export type WorkspacePredictionRow = Schema<"tournament.WorkspacePredictionRow">;
