import { describe, expect, it } from "vitest";

import type { Encounter } from "@/types/encounter.types";
import type { Player } from "@/types/team.types";

import { buildRecords, playerMatches } from "./tournamentTeams.model";
import { rosterNames } from "./tournamentOverview.model";

const player = (display: Player["display"]) => ({ display }) as Player;

describe("a team's series record", () => {
  const series = (status: string, ...scores: [number, number][]) =>
    ({
      status,
      teams: scores.map(([teamId, score], index) => ({ slot: index + 1, team_id: teamId, score }))
    }) as unknown as Encounter;

  it("counts wins, draws and losses of settled series only", () => {
    const records = buildRecords([
      series("completed", [1, 2], [2, 0]),
      series("completed", [1, 1], [3, 1]),
      // Neither a series still level in play nor a bye is a draw.
      series("in_progress", [1, 1], [4, 1]),
      series("completed", [4, 0])
    ]);

    expect(Object.fromEntries(records)).toEqual({
      1: { won: 1, drawn: 1, lost: 0 },
      2: { won: 0, drawn: 0, lost: 1 },
      3: { won: 0, drawn: 1, lost: 0 }
    });
  });
});

describe("a roster player's name in a game's tournament", () => {
  const riot = player({ name: "Faker", tag: "#KR1", canonical: "Lee#1234", snapshot: "OldFaker#EUW" });

  it("is found by the name shown, the account name or the one registered with", () => {
    expect(playerMatches(riot, "faker#kr1")).toBe(true);
    expect(playerMatches(riot, "lee")).toBe(true);
    expect(playerMatches(riot, "oldfaker")).toBe(true);
    expect(playerMatches(riot, "nobody")).toBe(false);
  });

  it("is listed without its tag", () => {
    const team = { players: [riot, player({ name: "Nyx", tag: null, canonical: null, snapshot: null })] };
    expect(rosterNames(team as never)).toBe("Faker · Nyx");
  });
});
