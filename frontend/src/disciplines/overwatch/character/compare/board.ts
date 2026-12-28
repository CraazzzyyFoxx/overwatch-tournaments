import type { CharacterLeaderboardEntry } from "@/types/statistics.types";

import type { StatColumnDef } from "./stat-columns";

/** One player's place on the board. The rank is the whole board's: a search narrows the rows, never renumbers them. */
export interface RankedEntry {
  entry: CharacterLeaderboardEntry;
  rank: number;
}

/** The sample floor's choices. */
export const MIN_GAMES_OPTIONS = [1, 3, 5, 10, 20] as const;

/** A board shorter than this gives way to a lower floor. */
const SHORT_BOARD = 10;

/**
 * The floor until the reader picks one: ten games, or the highest lower one that still ranks ten players, so a rare
 * character keeps a board. One tournament gives a player only a handful of games, so its board keeps everyone.
 */
export function defaultMinGames(rows: readonly CharacterLeaderboardEntry[], tournamentId: number | undefined): number {
  if (tournamentId !== undefined) return 1;
  return [10, 5, 3].find((floor) => atSampleFloor(rows, floor).length >= SHORT_BOARD) ?? 1;
}

/** `?min_games=`: one of the offered floors, else none picked. */
export function parseMinGames(value: string | null): number | undefined {
  return MIN_GAMES_OPTIONS.find((floor) => String(floor) === value);
}

/**
 * The players at or above the sample floor. Under it a per-10 average rests on a game or two, so the player is left
 * off the board rather than ranked on noise.
 */
export function atSampleFloor(
  rows: readonly CharacterLeaderboardEntry[],
  minGames: number
): CharacterLeaderboardEntry[] {
  return rows.filter((row) => row.games_played >= minGames);
}

/** The board: the floor's players in the column's order, ranked from 1. */
export function rankEntries(
  rows: readonly CharacterLeaderboardEntry[],
  minGames: number,
  def: StatColumnDef,
  dir: "asc" | "desc"
): RankedEntry[] {
  const sign = dir === "asc" ? 1 : -1;
  return atSampleFloor(rows, minGames)
    .sort((a, b) => (def.getValue(a) - def.getValue(b)) * sign)
    .map((entry, index) => ({ entry, rank: index + 1 }));
}

/** The ranked rows whose shown name (with its tag) or canonical name holds `query`, case-insensitively, each keeping its rank. */
export function searchEntries(ranked: readonly RankedEntry[], query: string): readonly RankedEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return ranked;
  return ranked.filter(({ entry: { display } }) =>
    [display.name + (display.tag ?? ""), display.canonical ?? ""].some((text) => text.toLocaleLowerCase().includes(needle))
  );
}

/** Count of `sorted` values below `value` (`strict`) or at most `value`; `sorted` is ascending. */
function countUpTo(sorted: readonly number[], value: number, strict: boolean): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (strict ? sorted[mid] < value : sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * The share (0..1) of the other ranked players a value beats in its column. Ties beat no one, and a lower-is-better
 * column counts the players above it, so a longer bar is a better player in every column. `sorted` is the column's
 * values over the ranked players, ascending.
 */
export function beatsShare(sorted: readonly number[], value: number, lowerIsBetter: boolean): number {
  const others = sorted.length - 1;
  if (others <= 0) return 1;
  const beaten = lowerIsBetter
    ? sorted.length - countUpTo(sorted, value, false)
    : countUpTo(sorted, value, true);
  return beaten / others;
}

/**
 * The sorted column's bar: the value as a share of the leader's, turned around for a lower-is-better column, so the leader's
 * bar is full and a weaker value's is shorter in every column.
 */
export function shareOfBest(best: number, value: number, lowerIsBetter: boolean): number {
  if (lowerIsBetter) return value <= 0 ? 1 : Math.min(best / value, 1);
  return best <= 0 ? 0 : Math.min(value / best, 1);
}
