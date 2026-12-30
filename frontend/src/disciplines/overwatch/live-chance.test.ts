import { describe, expect, it } from "vitest";

import { mapChance } from "./live-chance";

describe("the chance by kills", () => {
  it("is a half when the kills are even", () => {
    expect(mapChance(0, 0)).toBe(0.5);
    expect(mapChance(23, 23)).toBe(0.5);
  });

  it.each([
    [3, 1],
    [12, 20],
    [40, 4]
  ])("of the other side is the rest at %i:%i", (own, theirs) => {
    expect(mapChance(own, theirs) + mapChance(theirs, own)).toBeCloseTo(1, 12);
  });

  it("says more of a lead of six after 10 kills than after 80", () => {
    expect(mapChance(8, 2)).toBeGreaterThan(mapChance(43, 37));
    expect(mapChance(43, 37)).toBeGreaterThan(0.5);
  });

  it("is the one that was measured", () => {
    expect(mapChance(8, 2)).toBeCloseTo(0.769, 3);
  });
});
