import { describe, expect, it } from "vitest";

import { parsePlayersParams, playersSortHref } from "./statistics.model";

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
    expect(playersSortHref("titles", { discipline: undefined, query: "" })).toBe("/statistics");
    expect(playersSortHref("maps_won", { discipline: ["lol"], query: "fox" })).toBe(
      "/statistics?discipline=lol&q=fox&sort=maps_won"
    );
  });
});
