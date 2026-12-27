import type { CompareRow } from "@/app/(site)/users/compare/types";
import { formatDecimal, formatPercent, type NumberFormatter } from "@/lib/format";

/** Fewer maps than this and a place among all players is noise: none is shown. */
export const MIN_RANKED_MAPS = 10;
/** Less time on a character than this and the server averages nothing. */
export const MIN_HERO_SECONDS = 600;

export type CompareCardKey =
  | "results"
  | "play"
  | "experience"
  | "fight"
  | "damage"
  | "accuracy"
  | "healing"
  | "ultimates"
  | "other";

/** The cards of the overall comparison, each with its metrics in reading order. The maps won stand under the winrate. */
const OVERALL_CARDS: readonly (readonly [CompareCardKey, readonly string[]])[] = [
  [
    "results",
    ["maps_winrate", "avg_placement", "avg_playoff_placement", "avg_group_placement", "mvp_score_avg"]
  ],
  ["play", ["eliminations_avg_10", "final_blows_avg_10", "hero_damage_dealt_avg_10", "healing_dealt_avg_10"]],
  ["experience", ["achievements_count", "avg_closeness"]]
];

/** The cards of the character comparison. A stat no card names (another game's vocabulary) falls to the last one. */
const HERO_CARDS: readonly (readonly [CompareCardKey, readonly string[]])[] = [
  [
    "fight",
    [
      "eliminations",
      "final_blows",
      "deaths",
      "assists",
      "kd",
      "kda",
      "fbe",
      "solo_kills",
      "objective_kills",
      "multikills",
      "multikill_best",
      "first_picks",
      "first_deaths",
      "support_kills",
      "environmental_kills",
      "environmental_deaths"
    ]
  ],
  [
    "damage",
    [
      "hero_damage_dealt",
      "all_damage_dealt",
      "barrier_damage_dealt",
      "damage_taken",
      "damage_blocked",
      "damage_delta",
      "damage_fb"
    ]
  ],
  [
    "accuracy",
    [
      "weapon_accuracy",
      "critical_hit_accuracy",
      "scoped_accuracy",
      "scoped_critical_hit_accuracy",
      "critical_hits",
      "scoped_critical_hit_kills",
      "shots_fired",
      "shots_hit",
      "shots_missed",
      "scoped_shots_fired",
      "scoped_shots_hit"
    ]
  ],
  ["healing", ["healing_dealt", "healing_received", "self_healing", "defensive_assists", "offensive_assists"]],
  ["ultimates", ["ultimates_earned", "ultimates_used", "ultimate_kills"]]
];

export interface CompareCard {
  key: CompareCardKey;
  rows: CompareRow[];
}

/** The comparison's rows in cards. A row neither side has a figure in is left out, and so is a card left with none. */
export function compareCards(rows: CompareRow[], isHeroScope: boolean): CompareCard[] {
  const layout = isHeroScope ? HERO_CARDS : OVERALL_CARDS;
  const shown = new Map(
    rows.filter((row) => row.subjectValue || row.baselineValue).map((row) => [row.key, row])
  );
  const cards = layout.map(([key, metrics]): CompareCard => ({
    key,
    rows: metrics.flatMap((metric) => shown.get(metric) ?? [])
  }));
  if (isHeroScope) {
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
