import { describe, expect, it } from "vitest";

import type { Encounter } from "@/types/encounter.types";

import { currentMapName } from "./tournaments-helpers";

const game = (position: number, name: string, state: string) => ({
  position,
  map_id: position,
  map: { id: position, name },
  state,
  teams: []
});

const encounter = (fields: object) =>
  ({ status: "open", is_live: true, best_of: 3, teams: [], games: [], ...fields }) as unknown as Encounter;

describe("currentMapName", () => {
  it("names the map a room is on, from the games alone", () => {
    const games = [game(1, "Busan", "confirmed"), game(2, "Dorado", "awaiting_result")];

    expect(currentMapName(encounter({ games }))).toBe("Dorado");
    expect(currentMapName(encounter({}))).toBeNull();
  });
});
