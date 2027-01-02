import type { Narrow, Schema } from "@/types/api";
import type { CatalogEntityRead } from "@/types/catalog.types";
import { DivisionGridVersion } from "@/types/workspace.types";

/** A player's collected game career (`GET /users/{id}/career`); the meta fields are absent until the ladder meta is collected. */
export type CareerResponse = Schema<"stats.CareerResponse">;
export type CareerAccount = Schema<"stats.CareerAccount">;
export type CareerQueue = Schema<"stats.CareerQueue">;
export type CareerCharacter = Schema<"stats.CareerCharacter">;
export type CareerProfile = Schema<"stats.CareerProfile">;
export type PlayDaysResponse = Schema<"stats.PlayDaysResponse">;
export type PlayDay = Schema<"stats.PlayDay">;
export type PlayDayMark = Schema<"stats.PlayDayMark">;
export type PlayQueue = Schema<"stats.PlayQueue">;
export type PlaySession = Schema<"stats.PlaySession">;
export type PlayCharacter = Schema<"stats.PlayCharacter">;
export type PlayRate = Schema<"stats.PlayRate">;
export type PlayHighlight = Schema<"stats.PlayHighlight">;
export type PlayAccount = Schema<"stats.PlayAccount">;
export type PlayRefreshResponse = Schema<"stats.PlayRefreshResponse">;
export type PlayTier = Schema<"stats.PlayTier">;
export type UserSubRolesResponse = Schema<"stats.UserSubRolesResponse">;
/** One player's sub-role slugs by parent role code; a role with nothing to show is absent. */
export type SubRolesByRole = Readonly<Record<string, string>>;

/** One character's share (0..1) of the observed playtime of the returned set — a fraction, not a duration. */
export type CharacterPlaytime = Schema<"stats.CharacterPlaytime">;

/** A stat's best single-match value, with where it happened and who played it (named as their game names them). */
export type CharacterStatBest = Schema<"stats.CharacterStatBest">;

export type CharacterWithUserStats = Schema<"stats.CharacterWithUserStats">;

/** A character without its per-stat best-match records: what an overview card reads (smaller RSC props). */
export type CharacterSummary = Omit<CharacterWithUserStats, "stats"> & {
  stats: Omit<CharacterWithUserStats["stats"][number], "best" | "best_all">[];
};

export type SocialProvider =
  "battlenet" | "discord" | "twitch" | "boosty" | "vk" | "youtube" | "riot" | "steam" | "marvel_rivals";

export type SocialAccount = Narrow<Schema<"app.SocialAccountRead">, { provider: SocialProvider }>;

export type User = Narrow<Schema<"app.UserRead">, { social_accounts: SocialAccount[] }>;

/**
 * How a person is named on a surface owned by one game, resolved by the backend (`PersonDisplayRead`): the workspace
 * display name, else the game handle visible in scope (Steam: the persona), else the event snapshot, else the canonical
 * name. `canonical` builds the profile link (`null`: nobody to link to); `snapshot` is set only when it differs.
 */
export type PersonDisplay = Schema<"stats.PersonDisplayRead">;

/** A role's record in one game: maps, tournaments and the division it was last rated at (`null`: never rated). */
export type UserRoleSummary = Schema<"stats.UserRoleSummary">;

/** A profile role, with the grid its `division` is drawn on. */
export type UserRole = Schema<"stats.UserRole">;

/** One game of a cross-game profile (spec §6.6): its roles, tournaments and wins. */
export type UserGameSummary = Schema<"stats.UserGameSummary">;

export type UserTournamentWithStats = Schema<"stats.UserTournamentWithStats">;

/**
 * Narrow projections for user-scoped API responses.
 *
 * After P3-A these shapes are defined by `app-service` and don't reuse the
 * canonical Tournament/Encounter/Match/Player types from tournament-service.
 * They contain only the fields the user pages render.
 */

export type UserTournamentSummary = Schema<"stats.UserTournamentSummary">;

/**
 * A match inside a user-scoped encounter: the native header (participants with official result and observed
 * team facts) plus the viewer's facts and every observed member's whole-match totals of the stats the game's match
 * renderer ranks the viewer against (its `member_total_stats`; Overwatch: `overperformance_score`). No derived
 * value (placement, badge) rides on the wire: a discipline's renderer derives them from `viewer.facts` against
 * `member_totals`.
 */
export type MatchWithUserStats = Narrow<Schema<"stats.MatchReadWithUserStats">, { map: CatalogEntityRead }>;

export type EncounterWithUserStats = Narrow<Schema<"stats.EncounterReadWithUserStats">, { matches: MatchWithUserStats[] }>;

export type UserTournament = Schema<"stats.UserTournament">;

/** `/users/{id}/tournaments`: the rows, and once each the grid versions they name. */
export type UserTournamentList = Schema<"stats.UserTournamentList">;

/** A history row as the dossier draws it: its grid resolved from the list, and its encounters, read lazily
 *  (`/tournaments/{id}/encounters`) for the selected event only. */
export interface UserTournamentEntry extends UserTournament {
  division_grid_version: DivisionGridVersion | null;
  encounters: EncounterWithUserStats[];
}

/** A player's career in one read, shaped for the draft room's player card. */
export type UserDraftCard = Schema<"stats.UserDraftCard">;

export type UserProfile = Schema<"stats.UserProfile">;

export type UserMapRead = Schema<"stats.UserMap">;

export type UserMapCharacterStats = Schema<"stats.UserMapCharacterStats">;

export type UserMapsSummary = Schema<"stats.UserMapsSummary">;

export type UserBestTeammate = Schema<"stats.UserBestTeammate">;

/** An opponent by kills in the kill feed: `kills` the player made on them, `deaths` they made on the player. */
export type UserRival = Schema<"stats.UserRival">;

export type UserRivals = Schema<"stats.UserRivals">;

export type UserMatchesSummary = Narrow<
  Schema<"stats.UserMatchesSummary">,
  { stages: Record<"group" | "playoffs" | "finals", Schema<"stats.UserStageRecord">> }
>;

/** Full per-stat ranking of every player in a tournament lobby. */
export type LobbyLeaderboard = Schema<"stats.LobbyLeaderboard">;

/** A player as the search names them. */
export type MinimizedUser = Schema<"app.UserSearch">;

export type FavoritePlayer = Schema<"app.FavoritePlayerItem">;

export type UserOverviewRoleDivision = Schema<"stats.UserOverviewRoleDivision">;

export type UserOverviewRow = Schema<"stats.UserOverviewRow">;

export type UserOverviewStats = Schema<"stats.UserOverviewStats">;

export type UserCatalogEntry = Schema<"stats.UserCatalogEntry">;

export type UserCatalogResponse = Schema<"stats.UserCatalogResponse">;

/** The users index page, plus the grid versions its role divisions point at (none in the all-workspaces read). */
export type UserOverviewResponse = Schema<"stats.UserOverviewResponse">;

export type UserCompareBaselineMode = UserCompareResponse["baseline"]["mode"];

export type UserCompareResponse = Schema<"stats.UserCompareResponse">;

export type UserCharacterCompareResponse = Schema<"stats.UserCharacterCompareResponse">;
