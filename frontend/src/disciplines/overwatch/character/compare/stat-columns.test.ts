import { describe, expect, it } from "vitest";

import { formatterFor } from "@/lib/datetime/formatter";
import type { CharacterLeaderboardEntry } from "@/types/statistics.types";

import { COL, getDefaultColumnKeys, getLiveColumnKeys } from "./stat-columns";

describe("hero leaderboard default columns", () => {
  // The catalog sends `attrs.class` in lowercase; a capitalised lookup once gave tanks a column of zero healing.
  it("give each catalog class its own role columns", () => {
    const tank = getDefaultColumnKeys("tank");
    expect(tank).toEqual(expect.arrayContaining(["per10_damage_blocked", "per10_solo_kills"]));
    expect(tank).not.toContain("per10_healing");

    const damage = getDefaultColumnKeys("damage");
    expect(damage).toContain("kd");
    expect(damage).not.toContain("per10_healing");

    expect(getDefaultColumnKeys("support")).toContain("per10_healing");
  });
});

describe("hero leaderboard columns of one hero", () => {
  const played = (stats: Partial<CharacterLeaderboardEntry>) =>
    [{ per10_eliminations: 18, per10_damage: 8000, per10_deaths: 6, per10_final_blows: 9, per10_solo_kills: 2, kd: 3, per10_healing: 0, per10_damage_blocked: 0, ...stats } as CharacterLeaderboardEntry];

  it("drop a class stat nobody has on the hero and fill its place", () => {
    // Sombra is a support who heals nobody, Roadhog a tank who blocks nothing.
    expect(getLiveColumnKeys("support", played({}))).toEqual(["per10_eliminations", "per10_damage", "per10_deaths", "per10_final_blows", "kd"]);
    expect(getLiveColumnKeys("tank", played({}))).toEqual(["per10_eliminations", "per10_damage", "per10_deaths", "per10_solo_kills", "kd"]);
  });

  it("are the class's own where every stat counts, and before the board is read", () => {
    expect(getLiveColumnKeys("support", played({ per10_healing: 9000 }))).toEqual(getDefaultColumnKeys("support"));
    expect(getLiveColumnKeys("support", [])).toEqual(getDefaultColumnKeys("support"));
  });
});

describe("hero leaderboard accuracy columns", () => {
  it("print the API's fraction as percent points", () => {
    const en = formatterFor("en", "UTC");
    expect(COL.avg_weapon_accuracy.formatValue(en, 0.32)).toBe("32.0%");
    expect(COL.avg_crit_accuracy.formatValue(en, 0.055)).toBe("5.5%");
  });
});
