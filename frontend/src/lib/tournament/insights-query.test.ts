import { describe, expect, it } from "vitest";

import type { TournamentPlayerStatsResponse } from "@/types/tournament.types";

import { mapPlayerStats } from "./insights-query";

type PlayerRow = TournamentPlayerStatsResponse["players"][number];

const row = (player_id: number, place: number | null, maps: number): PlayerRow => ({
  player_id,
  maps,
  stats: place === null ? {} : { impact_rank: { value: place, rank: 1 } }
});
const read = (...players: PlayerRow[]) =>
  mapPlayerStats({ total_players: players.length, players });

describe("mapPlayerStats ranking", () => {
  it("leaves out whoever played fewer maps than the median, however well", () => {
    const { ranked, rankedFrom } = read(row(1, 1, 1), row(2, 3.42, 12), row(3, 3.6, 8), row(4, 5, 8));
    expect(rankedFrom).toBe(8);
    expect(ranked).toEqual([2, 3, 4]);
  });

  it("breaks an equal average place by maps played, then by id", () => {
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
