import { useTranslations } from "next-intl";
import { useCallback } from "react";

import {
  bracketRoundLabel,
  withoutUpperPrefix,
  type BracketRoundShape
} from "@/lib/bracket/round-name";

/** The names an abbreviation stands in. */
const SPOKEN = ["upperRound", "upperSemifinal", "upperFinal", "lowerRound", "lowerFinal"] as const;
const isSpoken = (key: string): key is (typeof SPOKEN)[number] => (SPOKEN as readonly string[]).includes(key);

/** Renders a signed round number as the name the bracket shows for it. */
export type BracketRoundLabelFormatter = (round: number, shape: BracketRoundShape) => string;

/**
 * The single renderer for a bracket round's name.
 *
 * Every translated screen that names a round goes through this, so the bracket,
 * the match lists and the pick-ban scope picker cannot drift into calling the
 * same round "Round 3" in one place and "UB Final" in another. The admin
 * editors render the same names through `bracketRoundLabelEn`.
 *
 * `bareUpper` drops the upper bracket's `UB` prefix — for the bracket tree,
 * whose upper rounds are already a labelled row of columns. `spoken` says the
 * brackets in words, "Lower bracket final" — for a broadcast, whose viewers
 * have no tree beside it to explain `LB`.
 */
export function useBracketRoundLabel(
  options: { bareUpper?: boolean; spoken?: boolean } = {}
): BracketRoundLabelFormatter {
  const t = useTranslations("bracket");
  const { bareUpper = false, spoken = false } = options;

  return useCallback(
    (round, shape) => {
      const label = bracketRoundLabel(round, shape);
      const { key, n } = bareUpper ? withoutUpperPrefix(label) : label;
      const name = spoken && isSpoken(key) ? (`spoken.${key}` as const) : key;
      return n === undefined ? t(name) : t(name, { n: String(n) });
    },
    [t, bareUpper, spoken]
  );
}
