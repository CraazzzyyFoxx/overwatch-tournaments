import { describe, expect, it } from "vitest";

import { compareCardLayout } from "@/disciplines/registry/compare-cards";

import { compareCards, formatPair, leadShare } from "./compare-cards";
import type { CompareRow } from "./types";

const row = (key: string, subjectValue: number | null, baselineValue: number | null, share = false): CompareRow => ({
  key,
  label: key,
  share,
  subjectValue,
  baselineValue,
  percentile: null,
  betterWorse: null
});

describe("compareCards", () => {
  it("drops rows neither side has a figure in, with the cards they leave empty", () => {
    const cards = compareCards([row("eliminations", 12, 0), row("deaths", 0, 0), row("shots_hit", null, 0)], compareCardLayout("overwatch"));
    expect(cards.map((card) => [card.key, card.rows.map((entry) => entry.key)])).toEqual([["fight", ["eliminations"]]]);
  });

  it("keeps another game's stats, in one list", () => {
    const cards = compareCards([row("cs_per_min", 7, 6), row("vision", 20, 31)], compareCardLayout("lol"));
    expect(cards.map((card) => [card.key, card.rows.length])).toEqual([["other", 2]]);
  });
});

it("fills the lead at twice the other's figure, whichever side of zero it is on", () => {
  expect(leadShare(10, 10)).toBe(0);
  expect(leadShare(15, 20)).toBe(0.5);
  expect(leadShare(940, 3652)).toBe(1);
  expect(leadShare(-300, 200)).toBe(1);
  expect(leadShare(0, 0)).toBe(0);
});

it("prints a pair as short as it stays telling", () => {
  const format = {
    number: (value: number, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat("en", options).format(value)
  };
  expect(formatPair(format, row("a", 12.09, 13.92))).toEqual(["12.1", "13.9"]);
  expect(formatPair(format, row("a", 6.97, 6.96))).toEqual(["6.97", "6.96"]);
  expect(formatPair(format, row("a", 6060.2, 939.79))).toEqual(["6,060", "940"]);
  expect(formatPair(format, row("a", 87, 12.24))).toEqual(["87", "12.2"]);
  expect(formatPair(format, row("a", 0.483, 0.41, true))).toEqual(["48.3%", "41%"]);
  expect(formatPair(format, row("a", null, 12))).toEqual(["—", "12"]);
});
