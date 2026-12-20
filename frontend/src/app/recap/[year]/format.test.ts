import { describe, expect, it } from "vitest";
import { formatAsOf } from "@/components/recap/RecapCardModel";

import {
  communityPath,
  formatInt,
  parseQuery,
  parseYear,
  plural,
  rarityTier,
  recapPath,
  splitDuration
} from "./format";

describe("recap url state", () => {
  it("accepts only a four digit year", () => {
    expect(parseYear("2026")).toBe(2026);
    for (const bad of ["26", "20260", "2026a", "-2026", "1999", "0x7e9"])
      expect(parseYear(bad)).toBeNull();
  });

  it("drops query values it cannot trust instead of repairing them", () => {
    expect(parseQuery({ scope: "7", community: "1", player_id: "599" })).toEqual({
      scope: "7",
      community: true,
      playerId: "599"
    });
    expect(parseQuery({ scope: "7 OR 1", community: "yes", player_id: "5;DROP" })).toEqual({
      scope: null,
      community: false,
      playerId: null
    });
    expect(parseQuery({ scope: ["3", "4"] }).scope).toBe("3");
  });

  it("round-trips a view and keeps the player id out of the shared community link", () => {
    expect(recapPath(2026, { scope: "all", community: false, playerId: null })).toBe("/recap/2026");
    expect(recapPath(2026, { scope: "3", community: false, playerId: "599" })).toBe(
      "/recap/2026?scope=3&player_id=599"
    );
    expect(communityPath(2026, "3")).toBe("/recap/2026?scope=3&community=1");
    expect(communityPath(2026, "all")).toBe("/recap/2026?community=1");
  });
});

describe("recap text", () => {
  it("picks the Russian plural form", () => {
    const forms = ["игрок", "игрока", "игроков"] as const;
    expect([1, 2, 5, 11, 12, 14, 21, 22, 25, 101, 111].map((n) => plural(n, forms))).toEqual([
      "игрок",
      "игрока",
      "игроков",
      "игроков",
      "игроков",
      "игроков",
      "игрок",
      "игрока",
      "игроков",
      "игрок",
      "игроков"
    ]);
  });

  it("groups thousands with a no-break space and rounds", () => {
    expect(formatInt(1234567.4)).toBe("1\u00a0234\u00a0567");
    expect(formatInt(999)).toBe("999");
    expect(formatInt(0)).toBe("0");
  });

  it("splits seconds into whole hours and minutes", () => {
    expect(splitDuration(3 * 3600 + 29 * 60 + 31)).toEqual({ hours: 3, minutes: 30 });
    expect(splitDuration(59)).toEqual({ hours: 0, minutes: 1 });
  });

  it("formats the snapshot date and ignores a malformed one", () => {
    expect(formatAsOf("2026-12-13")).toMatch(/^13 декабря 2026/);
    expect(formatAsOf("2026-12-13T00:00:00+03:00")).toBe(formatAsOf("2026-12-13"));
    expect(formatAsOf("soon")).toBe("");
  });

  it("treats an unknown rarity as common, never as rare", () => {
    expect(rarityTier("Мифическая")).toBe("mythic");
    expect(rarityTier("Редкая")).toBe("rare");
    expect(rarityTier("Обычная")).toBe("common");
    expect(rarityTier("Сверхъестественная")).toBe("common");
  });
});
