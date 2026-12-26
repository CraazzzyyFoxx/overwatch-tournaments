import { describe, expect, it } from "vitest";

import type { InternalBalancePayload } from "@/types/balancer-admin.types";

import { balanceFigures } from "./balance-figures";

const payload = (ratings: number[], rest: Omit<InternalBalancePayload, "teams"> = {}) =>
  ({
    teams: ratings.map((rating, i) => ({ id: i + 1, name: `Team ${i + 1}`, roster: { tank: [{ uuid: String(i), assigned_rating: rating }] } })),
    ...rest
  }) as unknown as InternalBalancePayload;

describe("balanceFigures", () => {
  it("reads the solver's counts and measures the spread on the teams", () => {
    const statistics = { mmr_std_dev: 125.1, off_role_count: 1, sub_role_collision_count: 2, unbalanced_count: 3 };
    expect(balanceFigures(payload([1047, 1434, 1200], { statistics }))).toEqual({
      deviation: 125.1,
      spread: 387,
      offRole: 1,
      collisions: 2,
      benched: 3
    });
  });

  it("keeps an unknown figure unknown: a zero would win the comparison", () => {
    expect(balanceFigures(payload([], { statistics: {} }))).toMatchObject({
      deviation: null,
      spread: null,
      offRole: null,
      collisions: null
    });
  });

  it("counts the spare players on the bench, not the solver's count from before a player was moved", () => {
    const benched_players = [{ uuid: "9" }] as InternalBalancePayload["benched_players"];
    expect(balanceFigures(payload([1000], { statistics: { unbalanced_count: 4 }, benched_players })).benched).toBe(1);
  });
});
