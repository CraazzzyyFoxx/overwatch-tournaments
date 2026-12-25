import { describe, expect, it } from "vitest";

import { parsePlayersParams, parseSeasonParams, playersSortHref, seasonYearHref } from "./statistics.model";

describe("statistics page model", () => {
  it("reads the players table state, falling back to the defaults", () => {
    expect(parsePlayersParams({})).toEqual({ sort: "titles", query: "", page: 1 });
    expect(parsePlayersParams({ sort: ["winrate"], q: "  fox ", page: "3" })).toEqual({
      sort: "winrate",
      query: "fox",
      page: 3
    });
    expect(parsePlayersParams({ sort: "value", page: "-2" })).toMatchObject({ sort: "titles", page: 1 });
  });

  it("keeps the game and the search on a sort header and never writes the default sort", () => {
    expect(playersSortHref("titles", { sort: "winrate", page: "4" })).toBe("/statistics");
    expect(playersSortHref("maps_won", { discipline: ["lol"], q: "fox" })).toBe(
      "/statistics?discipline=lol&q=fox&sort=maps_won"
    );
  });

  it("reads the season's own params, leaving an unreadable year to the server", () => {
    expect(parseSeasonParams({ q: "fox", page: "3" })).toEqual({ year: null, query: "", page: 1 });
    expect(parseSeasonParams({ season: ["2026"], season_q: " fox ", season_page: "2" })).toEqual({
      year: 2026,
      query: "fox",
      page: 2
    });
    for (const season of ["", "26", "2025", "2026.5", "last"]) expect(parseSeasonParams({ season }).year).toBeNull();
  });

  it("moves one table without touching the other", () => {
    const raw = { season: "2026", season_q: "fox", season_page: "2", q: "zed", sort: "winrate", page: "3" };
    expect(playersSortHref("titles", raw)).toBe("/statistics?season=2026&season_q=fox&season_page=2&q=zed");
    expect(seasonYearHref(2027, raw)).toBe("/statistics?season=2027&season_q=fox&q=zed&sort=winrate&page=3");
  });
});
