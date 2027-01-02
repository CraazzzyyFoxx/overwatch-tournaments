import type { Schema } from "@/types/api";
import type { PaginatedResponse } from "@/types/pagination.types";

export type TournamentStatistics = Schema<"tournament.TournamentStatistics">;

/** One tournament's average division per top-level role code of its game's rated dimension (unplayed roles absent). */
export type TournamentDivisionStatistics = Schema<"tournament.DivisionStatistics">;

export type PlayerStatistics = Schema<"stats.PlayerStatistics">;

/** `/statistics/players` orderings (always descending); `titles` is the default and never written to the URL. */
export const PLAYER_SORTS = ["titles", "tournaments", "maps_won", "winrate"] as const;
export type PlayerSort = (typeof PLAYER_SORTS)[number];

/** One row of the all-time players table. `rank` is over the whole population; a search never renumbers it. */
export type PlayerLeaderboardRow = Schema<"stats.PlayerLeaderboardRow">;

/** One row of a season's ranking; only the `counted` tournaments bring points. `rank` survives a search. */
export type SeasonLeaderboardRow = Schema<"stats.SeasonRow">;

/** `years`: every year with a season in this scope, newest first. */
export type SeasonLeaderboard = PaginatedResponse<SeasonLeaderboardRow> &
  Pick<Schema<"stats.SeasonResponse">, "year" | "years">;

/** The generated enum, as the literal union every caller already spells. */
export type StatRecordCode = StatRecord["code"];

/** One all-time record: its holder, the value and where it happened. A record with no data is absent, never null. */
export type StatRecord = Schema<"stats.StatRecord">;

/** One game's finished games per map, grouped by mode (a `null` mode last), most played first. */
export type MapStatsResponse = Schema<"stats.MapStatsResponse">;

export type TournamentOverall = Schema<"tournament.OverallStatistics">;

export type UserTournamentStat = Schema<"stats.UserTournamentStat">;

/** One player's row on a character's leaderboard (per-10 averages over the player's eligible matches). */
export type CharacterLeaderboardEntry = Schema<"stats.CharacterLeaderboardEntry">;
/**
 * A leaderboard page plus every division grid its rows' `div` is a number on (`division_grid_version_id`). Across
 * workspaces none: `div` is then a number on the game's native ladder (`null` for a game without one).
 */
export type CharacterLeaderboardResponse = Schema<"stats.CharacterLeaderboardResponse">;
