import type { Schema } from "@/types/api";

/**
 * One value the organizer records per team per game: kills, deaths, damage, a
 * penalty. The key is what the stage's formula reads; the label is the only
 * thing ever printed, so the table never invents a word for a column.
 */
export type FfaColumn = Schema<"tournament.FfaColumnRead">;

/** The stage's `ffa_scoring`, resolved for this lobby. */
export type FfaRules = Schema<"tournament.FfaRulesRead">;

export type FfaGameCell = Schema<"tournament.FfaGameCellRead">;

export type FfaLobbyRow = Schema<"tournament.FfaLobbyRowRead">;

export type FfaLobby = Schema<"tournament.FfaLobbyRead">;

/** One team's line of a game result. `placement` is null when the stage's
 *  formula does not read the place, and the server derives it from the points. */
export type FfaGameResultLineInput = Schema<"tournament.FfaGameResultLineInput">;

export type FfaGameResultsInput = Schema<"tournament.FfaGameResultsInput">;
