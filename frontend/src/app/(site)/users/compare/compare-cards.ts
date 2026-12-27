import type { CompareRow } from "@/app/(site)/users/compare/types";
import type { CompareCardKey, CompareCardLayout } from "@/disciplines/types";
import { formatDecimal, formatPercent, type NumberFormatter } from "@/lib/format";

/** Fewer maps than this and a place among all players is noise: none is shown. */
export const MIN_RANKED_MAPS = 10;
/** Less time on a character than this and the server averages nothing. */
export const MIN_HERO_SECONDS = 600;

/** The cards of the overall comparison, each with its metrics in reading order. The maps won stand under the winrate. */
const OVERALL_CARDS: CompareCardLayout = [
  [
    "results",
    ["maps_winrate", "avg_placement", "avg_playoff_placement", "avg_group_placement", "mvp_score_avg"]
  ],
  ["play", ["eliminations_avg_10", "final_blows_avg_10", "hero_damage_dealt_avg_10", "healing_dealt_avg_10"]],
  ["experience", ["achievements_count", "avg_closeness"]]
];

export interface CompareCard {
  key: CompareCardKey;
  rows: CompareRow[];
}

/**
 * The comparison's rows in cards: the overall ones, or the game's own for a character (`characterCards`), where a stat
 * no card names falls to the last one. A row neither side has a figure in is left out, and so is a card left with none.
 */
export function compareCards(rows: CompareRow[], characterCards: CompareCardLayout | null): CompareCard[] {
  const layout = characterCards ?? OVERALL_CARDS;
  const shown = new Map(
    rows.filter((row) => row.subjectValue || row.baselineValue).map((row) => [row.key, row])
  );
  const cards = layout.map(([key, metrics]): CompareCard => ({
    key,
    rows: metrics.flatMap((metric) => shown.get(metric) ?? [])
  }));
  if (characterCards) {
    const named = new Set(layout.flatMap(([, metrics]) => metrics));
    cards.push({ key: "other", rows: [...shown.values()].filter((row) => !named.has(row.key)) });
  }
  return cards.filter((card) => card.rows.length > 0);
}

/** The cards dealt in order into two columns, each to the shorter one so far (a card's head is about a row tall). */
export function cardColumns(cards: CompareCard[]): [CompareCard[], CompareCard[]] {
  const columns: [CompareCard[], CompareCard[]] = [[], []];
  const heights = [0, 0];
  for (const card of cards) {
    const shorter = heights[1] < heights[0] ? 1 : 0;
    columns[shorter].push(card);
    heights[shorter] += card.rows.length + 1;
  }
  return columns;
}

/** How far the better side leads, as the share of its half of the bar: full at twice the other's figure or more. */
export function leadShare(a: number, b: number): number {
  const larger = Math.max(Math.abs(a), Math.abs(b));
  return larger === 0 ? 0 : Math.min(1, (Math.abs(a - b) / larger) * 2);
}

/** A row's two figures, to as few decimals as still tell them apart: "13,3" and "13,1", but "6,97" and "6,96". */
export function formatPair(
  format: NumberFormatter,
  row: Pick<CompareRow, "subjectValue" | "baselineValue" | "share">
): [string, string] {
  const values = [row.subjectValue, row.baselineValue] as const;
  const known = values.filter((value) => value !== null);
  const print = (digits: number) =>
    values.map((value) => {
      if (value === null) return "—";
      if (row.share) return formatPercent(format, value, digits);
      return Number.isInteger(value) ? format.number(value) : formatDecimal(format, value, digits);
    }) as [string, string];

  const largest = Math.max(0, ...known.map(Math.abs));
  let digits = row.share ? 1 : largest >= 1000 ? 0 : largest < 1 ? 2 : 1;
  let printed = print(digits);
  while (digits < 2 && printed[0] === printed[1] && values[0] !== values[1]) {
    digits += 1;
    printed = print(digits);
  }
  return printed;
}
