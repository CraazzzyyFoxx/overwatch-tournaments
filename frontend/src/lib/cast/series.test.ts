import { describe, expect, it } from "vitest";

import type { CatalogEntityRead } from "@/types/catalog.types";
import type { EncounterGameState, PickBanState } from "@/types/tournament.types";

import { buildCastSeries, type CastSeriesInput } from "./series";

const entity = (id: number, name: string) =>
  ({ id, name, image_path: `/${name}.png`, attrs: {}, parent: { name: "Control" } }) as unknown as CatalogEntityRead;
const maps = new Map([entity(1, "Ilios"), entity(2, "Dorado"), entity(3, "Colosseo")].map((map) => [map.id, map]));
const heroes = new Map([entity(71, "Mercy"), entity(72, "Doomfist")].map((hero) => [hero.id, hero]));

// Participations 501 and 502 are the tournament teams 11 (slot 1) and 12 (slot 2).
const game = (
  position: number,
  score: [number, number] | null,
  { version = 1, state = score ? "confirmed" : "awaiting_result", map = position as number | null }: { version?: number; state?: EncounterGameState; map?: number | null } = {}
) => ({
  id: position,
  position,
  map_id: map,
  map: null,
  mode: null,
  state,
  result_version: version,
  teams: score
    ? [
        { encounter_team_id: 501, score: score[0] },
        { encounter_team_id: 502, score: score[1] }
      ]
    : []
});

function series(
  games: ReturnType<typeof game>[],
  rest: Partial<Omit<CastSeriesInput, "encounter">> & {
    bestOf?: number;
    status?: string;
    standing?: [number, number];
    matches?: unknown[];
  } = {}
) {
  const { bestOf = 5, status = "open", standing = [0, 0], matches = [], ...input } = rest;
  return buildCastSeries({
    encounter: {
      best_of: bestOf,
      status,
      teams: [
        { id: 501, slot: 1, team_id: 11, name: "One", score: standing[0] },
        { id: 502, slot: 2, team_id: 12, name: "Two", score: standing[1] }
      ],
      games,
      matches
    } as unknown as CastSeriesInput["encounter"],
    mapState: null,
    heroState: null,
    marks: [],
    swapped: false,
    maps,
    heroes,
    ...input
  });
}
const states = (result: ReturnType<typeof series>) => result.games.map((row) => row.state);

describe("buildCastSeries", () => {
  it("opens on the first map before anything is played or picked", () => {
    const result = series([]);
    expect(result.score).toEqual({ a: 0, b: 0 });
    expect(states(result)).toEqual(["current", "planned", "planned", "planned", "planned"]);
    expect(result.games[0]).toMatchObject({ mapName: null, winner: null, marked: false });
  });

  it("counts a mark on the current map at once and moves on to the next one", () => {
    const result = series([game(1, [2, 1]), game(2, null)], { marks: [{ position: 2, team_id: 12 }] });
    expect(result.score).toEqual({ a: 1, b: 1 });
    expect(result.games[1]).toMatchObject({ state: "done", winner: "b", marked: true, score: null, mapName: "Dorado" });
    expect(states(result)).toEqual(["done", "done", "current", "planned", "planned"]);
  });

  it("drops a mark the moment the official result of that map disagrees with it", () => {
    const result = series([game(1, [2, 1]), game(2, [3, 0])], { marks: [{ position: 2, team_id: 12 }] });
    expect(result.score).toEqual({ a: 2, b: 0 });
    expect(result.games[1]).toMatchObject({ winner: "a", marked: false, score: { a: 3, b: 0 } });
  });

  it("does not take a claim or a dispute for a result", () => {
    const result = series([game(1, [2, 0], { state: "disputed" })], { marks: [{ position: 1, team_id: 12 }] });
    expect(result.score).toEqual({ a: 0, b: 1 });
  });

  it("ignores a mark for a team that is not in the match", () => {
    expect(series([], { marks: [{ position: 1, team_id: 99 }] }).score).toEqual({ a: 0, b: 0 });
  });

  it("believes the newer of the two reads of one result", () => {
    const room = {
      pool: [],
      games: [{ ...game(1, null), state: "confirmed", result_version: 2, results: game(1, [0, 2]).teams, teams: undefined }]
    } as unknown as PickBanState;
    delete (room.games![0] as { teams?: unknown }).teams;
    expect(series([game(1, [2, 0])], { mapState: room }).score).toEqual({ a: 0, b: 1 });
    expect(series([game(1, [2, 0], { version: 3 })], { mapState: room }).score).toEqual({ a: 1, b: 0 });
  });

  it("mirrors score, winners, marks and bans when the sides are swapped", () => {
    const heroState = {
      sequence: [{ index: 0, round: 1, action: "ban", blind: false }],
      submissions: [
        { step_index: 0, encounter_team_id: 501, attempt: 1, state: "revealed", items: [{ item_id: 71 }] },
        { step_index: 0, encounter_team_id: 502, attempt: 1, state: "revealed", items: [{ item_id: 72 }] }
      ]
    } as unknown as PickBanState;
    const input = { heroState, marks: [{ position: 2, team_id: 11 }] };
    const straight = series([game(1, [1, 3])], input);
    const swapped = series([game(1, [1, 3])], { ...input, swapped: true });
    expect(straight.games[0]).toMatchObject({ score: { a: 1, b: 3 }, winner: "b" });
    expect(straight.games[0].bans.a[0].name).toBe("Mercy");
    expect(straight.games[1]).toMatchObject({ winner: "a", marked: true });
    expect(swapped.games[0]).toMatchObject({ score: { a: 3, b: 1 }, winner: "a" });
    expect(swapped.games[0].bans.a[0].name).toBe("Doomfist");
    expect(swapped.games[1]).toMatchObject({ winner: "b", marked: true });
    expect([straight.score, swapped.score]).toEqual([{ a: 1, b: 1 }, { a: 1, b: 1 }]);
  });

  it("keeps bans on the map they were made for", () => {
    const heroState = {
      sequence: [
        { index: 0, round: 1, action: "ban", blind: false },
        { index: 1, round: 2, action: "ban", blind: true }
      ],
      submissions: [
        { step_index: 0, encounter_team_id: 501, attempt: 1, state: "revealed", items: [{ item_id: 71 }] },
        // A blind draft nobody may see yet.
        { step_index: 1, encounter_team_id: 501, attempt: 1, state: "locked", items: [{ item_id: 72 }] }
      ]
    } as unknown as PickBanState;
    const { games } = series([game(1, [2, 0])], { heroState });
    expect(games.map((row) => row.bans.a.length)).toEqual([1, 0, 0, 0, 0]);
  });

  it("ends on the deciding map: nothing current, no unplayed maps", () => {
    const clinched = series([game(1, [2, 0]), game(2, [2, 0])], { marks: [{ position: 3, team_id: 11 }] });
    expect(clinched.score).toEqual({ a: 3, b: 0 });
    expect(states(clinched)).toEqual(["done", "done", "done"]);

    const completed = series([game(1, [2, 0])], { bestOf: 3, status: "completed", standing: [2, 1] });
    expect(completed.score).toEqual({ a: 2, b: 1 });
    expect(states(completed)).toEqual(["done"]);
  });

  it("forgets every mark once the series is officially over", () => {
    // A technical loss: the first map was marked for the team that lost.
    const result = series([], { bestOf: 3, status: "completed", standing: [0, 2], marks: [{ position: 1, team_id: 11 }] });
    expect(result.score).toEqual({ a: 0, b: 2 });
    expect(result.games).toEqual([]);
  });

  it("passes a drawn map to nobody and plays on", () => {
    const result = series([game(1, [1, 1])], { bestOf: 2 });
    expect(result.games[0]).toMatchObject({ state: "done", winner: null, score: { a: 1, b: 1 } });
    expect(result.score).toEqual({ a: 0, b: 0 });
    expect(states(result)).toEqual(["done", "current"]);
    expect(states(series([game(1, [2, 0]), game(2, [0, 2])], { bestOf: 2 }))).toEqual(["done", "done"]);
  });

  it("shows the series score an organizer keeps by hand", () => {
    expect(series([], { standing: [1, 0] }).score).toEqual({ a: 1, b: 0 });
    expect(series([], { standing: [1, 0], marks: [{ position: 1, team_id: 11 }] }).score).toEqual({ a: 1, b: 0 });
  });

  it("names a picked map before its game exists", () => {
    const mapState = {
      pool: [
        { item_id: 3, status: "picked", action_index: 1, order: 9 },
        { item_id: 2, status: "picked", action_index: 4, order: 1 },
        { item_id: 1, status: "banned", action_index: 0, order: 2 }
      ]
    } as unknown as PickBanState;
    const { games } = series([], { mapState });
    expect(games.map((row) => row.mapName)).toEqual(["Colosseo", "Dorado", null, null, null]);
    expect(games[0]).toMatchObject({ mapUrl: "/Colosseo.png", mode: "Control" });
  });

  it("reads an old series off its logs only once it is over", () => {
    const log = {
      map_id: 1,
      map_index: 1,
      participants: [
        { encounter_team_id: 501, team_facts: { score: 3 } },
        { encounter_team_id: 502, team_facts: { score: 1 } }
      ]
    };
    expect(series([], { matches: [log] }).games[0]).toMatchObject({ state: "current", score: null, mapName: "Ilios" });
    expect(series([], { matches: [log], status: "completed", standing: [3, 0] }).games).toMatchObject([
      { state: "done", score: { a: 3, b: 1 }, winner: "a" }
    ]);
  });
});
