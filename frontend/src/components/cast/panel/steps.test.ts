import { describe, expect, it } from "vitest";

import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import { buildCastSeries } from "@/lib/cast/series";
import type { CastObs, CastSceneKey } from "@/types/cast.types";
import type { Encounter } from "@/types/encounter.types";

import type { AirMatch, MatchGroup, MatchOption, MatchStage } from "./model";
import { nextStep, offerMatch } from "./steps";

const RED = 71;
const BLUE = 72;
const obs: CastObs = {
  scene: null,
  scenes: [...CAST_SCENE_KEYS],
  streaming: true,
  replay: true,
  level: 4,
  live: false,
  seen_at: ""
};

interface Air {
  bestOf?: number;
  /** Winners of the maps with an official result, in play order. */
  official?: number[];
  /** Winners by the caster's word, by position. */
  marks?: Record<number, number>;
  /** Maps whose bans are made. */
  banned?: number[];
  turn?: "map" | "hero";
  /** The results of the last map have been on screen. */
  resultsShown?: boolean;
}

function airMatch({ bestOf = 3, official = [], marks = {}, banned = [], turn }: Air): AirMatch {
  const teams = [
    { id: 10, slot: 1, team_id: RED, name: "Red", score: 0 },
    { id: 20, slot: 2, team_id: BLUE, name: "Blue", score: 0 }
  ];
  const games = official.map((winner, index) => ({
    position: index + 1,
    state: "confirmed",
    map_id: null,
    map: null,
    mode: null,
    result_version: 1,
    teams: teams.map((team) => ({ encounter_team_id: team.id, slot: team.slot, score: team.team_id === winner ? 2 : 0 }))
  }));
  const series = buildCastSeries({
    encounter: { best_of: bestOf, status: "open", teams, games, matches: [] } as unknown as Encounter,
    mapState: null,
    heroState: null,
    marks: Object.entries(marks).map(([position, team_id]) => ({ position: Number(position), team_id })),
    swapped: false,
    maps: new Map(),
    heroes: new Map()
  });
  const hero = (id: number) => ({ id, name: "Hero", imageUrl: null });
  return {
    encounterId: 9,
    ...series,
    games: series.games.map((game) => ({
      ...game,
      bans: banned.includes(game.position) ? { a: [hero(game.position)], b: [] } : { a: [], b: [] }
    })),
    teams: { a: { id: 10, name: "Red" }, b: { id: 20, name: "Blue" } },
    turn: turn ? { kind: turn } : null
  } as unknown as AirMatch;
}

function onAir(
  air: Air,
  stage: MatchStage | undefined,
  scene: CastSceneKey | null,
  report: CastObs | null = obs,
  encounter?: Encounter
) {
  const { hint, action } = nextStep({
    state: { scene },
    obs: report && { ...report, scene },
    match: airMatch(air),
    encounter,
    resultsShown: air.resultsShown ?? false,
    stage,
    offer: null,
    open: []
  });
  return { hint: hint.map(({ key }) => key), values: hint[0]?.values, label: action?.label ?? null, update: action?.update };
}

describe("a Bo3 from the first ban to the break", () => {
  const playing = (map: number): MatchStage => ({ kind: "playing", map });
  const bans = (map: number): MatchStage => ({ kind: "bans", map });

  it.each<[string, Air, MatchStage, CastSceneKey, string | null]>([
    ["the teams get ready", {}, { kind: "waitingBoth" }, "rosters", null],
    ["they pick maps", { turn: "map" }, { kind: "maps" }, "rosters", "bans"],
    ["they ban heroes", { turn: "hero" }, bans(1), "bans", null],
    ["map 1 is played", { banned: [1] }, playing(1), "bans", "match"],
    ["the game is on screen", { banned: [1] }, playing(1), "match", null],
    ["the caster marks it first", { banned: [1], marks: { 1: RED } }, playing(1), "match", "mapResult"],
    ["its results are on screen", { banned: [1], marks: { 1: RED } }, playing(1), "result", null],
    ["the captains confirm it, map 2 has no bans yet", { banned: [1], official: [RED] }, playing(2), "match", "mapResult"],
    ["the bans of map 2 open", { banned: [1], official: [RED], turn: "hero" }, bans(2), "result", "bans"],
    ["map 2 is played", { banned: [1, 2], official: [RED] }, playing(2), "bans", "match"],
    ["a break in the middle", { banned: [1, 2], official: [RED] }, playing(2), "pause", "match"],
    ["map 3 is played", { banned: [1, 2, 3], official: [RED, BLUE] }, playing(3), "bans", "match"],
    ["the series is over", { banned: [1, 2, 3], official: [RED, BLUE, RED] }, { kind: "done", score: "2:1" }, "match", "result"],
    ["after the results", { official: [RED, BLUE, RED] }, { kind: "done", score: "2:1" }, "result", "bracket"],
    ["after the bracket", { official: [RED, BLUE, RED] }, { kind: "done", score: "2:1" }, "bracket", "endPause"]
  ])("%s", (_case, air, stage, scene, label) => {
    expect(onAir(air, stage, scene).label).toBe(label);
  });

  it("ends the match and starts the break in one press", () => {
    expect(onAir({ official: [RED, RED] }, undefined, "bracket").update).toEqual({
      encounter_id: null,
      seen_encounter_id: 9,
      scene: "pause",
      pause_minutes: 5
    });
  });
});

describe("a result that changes", () => {
  it("goes on with the series when the last map is given to the other team", () => {
    expect(onAir({ banned: [1, 2], official: [RED, RED] }, undefined, "match").label).toBe("result");
    expect(onAir({ banned: [1, 2], official: [RED, BLUE] }, undefined, "match")).toMatchObject({
      hint: ["mapWon"],
      label: "mapResult"
    });
  });

  it("goes back to the map whose mark is taken back", () => {
    expect(onAir({ banned: [1], marks: { 1: RED } }, { kind: "playing", map: 1 }, "result").label).toBeNull();
    expect(onAir({ banned: [1] }, { kind: "playing", map: 1 }, "result").label).toBe("match");
  });
});

it("follows the bans for a caster who may not see the rooms", () => {
  const stage: MatchStage = { kind: "upcoming" };
  expect(onAir({}, stage, "rosters").label).toBeNull();
  expect(onAir({ turn: "hero" }, stage, "rosters").label).toBe("bans");
  expect(onAir({ banned: [1] }, stage, "bans").label).toBe("match");
});

it("leads back to the game after the results where nobody bans", () => {
  expect(onAir({ marks: { 1: RED } }, { kind: "playing", map: 1 }, "match").label).toBe("mapResult");
  expect(onAir({ marks: { 1: RED } }, { kind: "playing", map: 1 }, "result").label).toBe("match");
});

describe("once the results of a map have been on screen", () => {
  it("takes the next map as played where nobody bans, even while the last one stands on a mark", () => {
    const shown: Air = { marks: { 1: RED }, resultsShown: true };
    expect(onAir(shown, { kind: "playing", map: 1 }, "match")).toMatchObject({ hint: ["playing", "onScreen"], values: { map: 2 }, label: null });
    expect(onAir(shown, { kind: "playing", map: 1 }, "pause")).toMatchObject({ hint: ["playing"], label: "match" });
    expect(onAir({ official: [RED], resultsShown: true }, undefined, "pause").label).toBe("match");
  });

  it("waits for the bans without offering the results again", () => {
    const shown: Air = { banned: [1], marks: { 1: RED }, resultsShown: true };
    expect(onAir(shown, { kind: "playing", map: 1 }, "match")).toMatchObject({ hint: ["mapWon", "waitBans"], label: null });
    expect(onAir({ ...shown, turn: "hero" }, undefined, "match").label).toBe("bans");
  });
});

describe("a series decided by the organizer", () => {
  const decided = (placements: [number, number] | null) =>
    ({
      status: "completed",
      matches: [],
      teams: [
        { id: 10, slot: 1, team_id: RED, score: 1, placement: placements?.[0] ?? null },
        { id: 20, slot: 2, team_id: BLUE, score: 1, placement: placements?.[1] ?? null }
      ]
    }) as unknown as Encounter;

  it("names the official winner, not the team with more maps", () => {
    expect(onAir({ official: [RED, RED] }, undefined, "match", obs, decided([2, 1]))).toMatchObject({
      hint: ["won", "thenBracket"],
      values: { team: "Blue" }
    });
  });

  it("names the winner of a tie, and nobody while a tie stays one", () => {
    const tie: Air = { bestOf: 2, official: [RED, BLUE] };
    expect(onAir(tie, undefined, "match", obs, decided([1, 2])).values).toEqual({ team: "Red" });
    expect(onAir(tie, undefined, "match", obs, decided(null)).hint[0]).toBe("drawn");
  });
});

describe("an OBS that cannot do it", () => {
  const over: Air = { official: [RED, RED] };
  const without = (...missing: CastSceneKey[]): CastObs => ({
    ...obs,
    scenes: obs.scenes.filter((scene) => !missing.includes(scene))
  });

  it("is not offered a scene it does not have", () => {
    expect(onAir({ turn: "hero" }, undefined, "match", without("bans"))).toMatchObject({ hint: ["choosing.hero"], label: null });
    expect(onAir(over, undefined, "match", without("result")).label).toBe("bracket");
    expect(onAir(over, undefined, "result", without("bracket")).label).toBe("endPause");
    expect(onAir(over, undefined, "bracket", without("pause")).update).toEqual({ encounter_id: null, seen_encounter_id: 9, pause_minutes: 5 });
  });

  it.each([
    ["is away", null],
    ["does not let the panel switch", { ...obs, level: 3 }],
    ["tells nothing", { ...obs, level: 1, scenes: [] }]
  ])("is offered no scene at all when it %s", (_case, report) => {
    expect(onAir({ turn: "hero" }, undefined, "match", report).label).toBeNull();
    expect(onAir(over, undefined, "match", report).update).toEqual({ encounter_id: null, seen_encounter_id: 9, pause_minutes: 5 });
  });

  it("is not said to show a scene that was only asked for", () => {
    expect(onAir({ turn: "hero" }, undefined, "bans", null).hint).toEqual(["choosing.hero"]);
  });
});

describe("nothing on air", () => {
  const option = (id: number, kind: "ready" | "waitingBoth" | "maps", teams: [number, number | null]): MatchOption => ({
    id,
    names: [`T${teams[0]}`, teams[1] === null ? null : `T${teams[1]}`],
    teamIds: teams.filter((team) => team !== null),
    order: id,
    selectable: teams[1] !== null,
    stage: { kind }
  });
  const done = (id: number, teams: [number, number]): MatchOption => ({
    ...option(id, "ready", teams),
    stage: { kind: "done", score: "2:0" }
  });
  const group = (...matches: MatchOption[]): MatchGroup[] => [{ key: "1", heading: "R1", matches }];
  const step = (
    { open = [], finished = [] }: { open?: MatchGroup[]; finished?: MatchOption[] },
    { next = null, aired = [], report = obs }: { next?: number | null; aired?: number[]; report?: CastObs | null } = {}
  ) => {
    const offer = offerMatch({ open, finished }, next, aired);
    const { hint, action } = nextStep({ state: { scene: "pause" }, obs: report, match: null, encounter: undefined, resultsShown: false, stage: undefined, offer, open });
    return { id: offer?.match.id ?? null, hint: hint.map(({ key }) => key), update: action?.update ?? null };
  };

  it("offers ready teams, then a match in play, then the rest", () => {
    const [waiting, played, ready] = [option(1, "waitingBoth", [1, 2]), option(2, "maps", [3, 4]), option(3, "ready", [5, 6])];
    expect(step({ open: group(played, waiting, ready) }).id).toBe(3);
    expect(step({ open: group(played, waiting) }).id).toBe(2);
    expect(step({ open: group(waiting) }).id).toBe(1);
  });

  it("prefers the teams shown least, then the order of the bracket, and never a match shown already", () => {
    const open = group(option(4, "ready", [5, 6]), option(3, "ready", [3, 4]), option(2, "ready", [1, 7]));
    const finished = [done(1, [1, 2])];
    expect(step({ open, finished }, { aired: [1] })).toMatchObject({ id: 3, hint: ["offer.ready", "unseenBoth"] });
    expect(step({ open, finished }, { aired: [1, 3, 4] })).toMatchObject({ id: 2, hint: ["offer.ready", "unseen"] });
  });

  it("puts ready teams on air with their rosters, or without the scene OBS cannot show", () => {
    const open = group(option(1, "ready", [1, 2]));
    expect(step({ open }).update).toEqual({ encounter_id: 1, seen_encounter_id: null, scene: "rosters" });
    expect(step({ open }, { report: null }).update).toEqual({ encounter_id: 1, seen_encounter_id: null });
  });

  it("warns teams that are not ready once, then waits for them", () => {
    const open = group(option(1, "waitingBoth", [1, 2]));
    expect(step({ open }).update).toEqual({ next_encounter_id: 1 });
    expect(step({ open }, { next: 1 })).toEqual({ id: 1, hint: ["warned.waitingBoth"], update: null });
  });

  it("keeps the match the caster has picked, even one shown before", () => {
    const open = group(option(1, "ready", [1, 2]), option(2, "waitingBoth", [3, 4]));
    expect(step({ open }, { next: 2 }).id).toBe(2);
    expect(step({ open, finished: [done(3, [5, 6])] }, { next: 3, aired: [3] }).id).toBe(3);
  });

  it("says why there is nothing to offer", () => {
    const half = option(1, "waitingBoth", [1, null]);
    expect(step({ open: group(half) })).toEqual({ id: null, hint: ["none.unknown"], update: null });
    expect(step({ open: group(half, option(2, "ready", [2, 3])) }, { aired: [2] })).toEqual({
      id: null,
      hint: ["none.shown"],
      update: null
    });
    expect(step({ finished: [done(1, [1, 2])] })).toEqual({ id: null, hint: [], update: null });
  });
});
