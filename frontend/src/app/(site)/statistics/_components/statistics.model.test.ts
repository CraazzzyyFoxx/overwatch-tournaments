import { describe, expect, it } from "vitest";

import { boardHref, parseStatisticsParams, playersSortHref, seasonYearHref } from "./statistics.model";

describe("statistics page model", () => {
  it("opens on the season, falling back to the defaults", () => {
    const defaults = { board: "season", year: null, sort: "titles", query: "", page: 1 };
    expect(parseStatisticsParams({})).toEqual(defaults);
    expect(parseStatisticsParams({ board: "x", season: "last", sort: "value", page: "-2" })).toEqual(defaults);
    for (const season of ["", "26", "2025", "2026.5"]) expect(parseStatisticsParams({ season }).year).toBeNull();
    expect(parseStatisticsParams({ season: ["2026"], q: "  fox ", page: "3" })).toEqual({
      board: "season",
      year: 2026,
      sort: "titles",
      query: "fox",
      page: 3
    });
  });

  it("opens the all-time table by its name or by a sort, which an older link carries alone", () => {
    expect(parseStatisticsParams({ board: "all" })).toMatchObject({ board: "all", sort: "titles" });
    expect(parseStatisticsParams({ sort: ["winrate"] })).toMatchObject({ board: "all", sort: "winrate" });
    expect(parseStatisticsParams({ sort: "titles" }).board).toBe("all");
  });

  it("writes addresses the page reads back, keeping the game, the year and the search but not the page", () => {
    const raw = { discipline: ["lol"], season: "2026", q: "fox", sort: "winrate", page: "4" };
    expect(boardHref("season", raw)).toBe("/statistics?discipline=lol&season=2026&q=fox");
    expect(boardHref("all", raw)).toBe("/statistics?discipline=lol&season=2026&board=all&q=fox");
    expect(playersSortHref("titles", raw)).toBe(boardHref("all", raw));
    expect(playersSortHref("maps_won", { board: "all", page: "2" })).toBe("/statistics?sort=maps_won");
    expect(seasonYearHref(2027, raw)).toBe("/statistics?discipline=lol&season=2027&q=fox&sort=winrate");
  });
});
