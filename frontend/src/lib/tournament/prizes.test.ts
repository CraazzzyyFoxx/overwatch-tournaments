import { describe, expect, it } from "vitest";

import { formatterFor } from "@/lib/datetime/formatter";
import type { PrizePool } from "@/types/tournament.types";
import { prizeAmount, prizeOfPlace, prizesBelow, repeatedPlace, splitTotal } from "./prizes";

const pool: PrizePool = {
  currency: "RUB",
  amount: 100_000,
  places: [
    { place_from: 1, place_to: 1, amount: 50_000, text: "Skin" },
    { place_from: 2, place_to: 2, amount: 20_000 },
    { place_from: 3, place_to: 4, amount: 15_000 }
  ]
};

describe("prizes", () => {
  it("writes whole units with the currency's symbol", () => {
    const format = formatterFor("ru", "UTC");
    expect(prizeAmount(format, 100_000, "RUB").replace(/\s/g, " ")).toBe("100 000 ₽");
    expect(prizeAmount(format, 500, "KZT").replace(/\s/g, " ")).toBe("500 ₸");
  });

  it("cuts one place out of a range", () => {
    expect(prizeOfPlace(pool, 3)).toMatchObject({ place_from: 3, place_to: 3, amount: 15_000 });
    expect(prizeOfPlace(pool, 5)).toBeNull();
  });

  it("leaves the podium's places out of the rest, a shared range keeps its tail", () => {
    expect(prizesBelow(pool, 3)).toEqual([{ place_from: 4, place_to: 4, amount: 15_000 }]);
    expect(prizesBelow(pool, 2)).toEqual([{ place_from: 3, place_to: 4, amount: 15_000 }]);
    expect(prizesBelow(pool, 4)).toEqual([]);
  });

  it("counts a range once per place", () => {
    expect(splitTotal(pool.places)).toBe(100_000);
  });

  it("names the place two rows share, whatever their order", () => {
    expect(repeatedPlace(pool.places)).toBeNull();
    expect(
      repeatedPlace([
        { place_from: 4, place_to: 4, amount: 1 },
        { place_from: 3, place_to: 8, amount: 1 }
      ])
    ).toBe(4);
  });
});
