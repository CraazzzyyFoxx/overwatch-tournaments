import { describe, expect, it } from "vitest";

import type { TournamentPlayerStatsResponse } from "@/types/tournament.types";

import { mapPlayerStats } from "./insights-query";

type PlayerRow = TournamentPlayerStatsResponse["players"][number];

const row = (player_id: number, rank: number | null, maps: number, value = 3): PlayerRow => ({
  player_id,
  display: { name: `p${player_id}`, tag: null, canonical: null, snapshot: null },
  maps,
  stats: rank === null ? {} : { impact_rank: { value, rank } }
});
const read = (...players: PlayerRow[]) =>
  mapPlayerStats({ total_players: players.length, players });

describe("mapPlayerStats ranking", () => {
  it("leaves out whoever played fewer maps than the median, however well", () => {
    const { ranked, rankedFrom } = read(row(1, 1, 1), row(2, 2, 12), row(3, 3, 8), row(4, 4, 8));
    expect(rankedFrom).toBe(8);
    expect(ranked).toEqual([2, 3, 4]);
  });

  it("goes by the server's rank when two averages round to the same value", () => {
    // 19/8 beats 31/13, though both read 2.38 and the latter has more maps.
    expect(read(row(5, 2, 13, 2.38), row(6, 1, 8, 2.38), row(7, 3, 8)).ranked).toEqual([6, 5, 7]);
  });

  it("breaks an equal rank by maps played, then by id", () => {
    expect(read(row(9, 3, 6), row(4, 3, 6), row(7, 3, 7)).ranked).toEqual([7, 4, 9]);
  });

  it("ignores players without a place when taking the median", () => {
    const { ranked, rankedFrom } = read(row(1, null, 0), row(2, null, 0), row(3, 4, 5));
    expect(rankedFrom).toBe(5);
    expect(ranked).toEqual([3]);
  });

  it("ranks nobody in a tournament without match logs", () => {
    expect(read()).toMatchObject({ ranked: [], rankedFrom: 0 });
  });
});
