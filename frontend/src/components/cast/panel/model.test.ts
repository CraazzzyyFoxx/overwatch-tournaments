import { describe, expect, it } from "vitest";

import { buildCastSeries, castSeats } from "@/lib/cast/series";
import type { PregameRoomRow } from "@/types/admin.types";
import type { CastMark } from "@/types/cast.types";
import type { Encounter } from "@/types/encounter.types";

import {
  groupMatches,
  lastMarked,
  markFor,
  matchStage,
  plannedStart,
  sceneBlock,
  selectableTournaments,
  shownScene,
  tellsScene
} from "./model";

const RED = 71;
const BLUE = 72;

const seat = (slot: number, teamId: number | null, name: string, score = 0) => ({
  id: slot * 10,
  slot,
  team_id: teamId,
  name,
  score,
  placement: null
});

const encounter = (overrides: object = {}) =>
  ({
    id: 1,
    slot_count: 2,
    scoring_preset: "wins",
    round: 1,
    best_of: 5,
    status: "open",
    is_live: false,
    stage_id: 1,
    stage: { id: 1, name: "Playoff", order: 1, stage_type: "single_elimination" },
    teams: [seat(1, RED, "Red"), seat(2, BLUE, "Blue")],
    games: [],
    matches: [],
    ...overrides
  }) as unknown as Encounter;

const room = (overrides: object = {}) =>
  ({
    encounter_id: 1,
    phase: "readiness",
    teams: [
      { encounter_team_id: 10, slot: 1, team_id: RED, name: "Red", score: 0 },
      { encounter_team_id: 20, slot: 2, team_id: BLUE, name: "Blue", score: 0 }
    ],
    readiness: {},
    map: null,
    hero: null,
    games: { total: 0, confirmed: 0, disputed: 0, awaiting_result: 0 },
    ...overrides
  }) as unknown as PregameRoomRow;

/** The match as `useCastData` hands it over: the scenes' own series function, sides already swapped. */
function onAir({ marks = [], swapped = false, ...overrides }: { marks?: CastMark[]; swapped?: boolean; games?: object[] }) {
  const source = encounter(overrides);
  const series = buildCastSeries({
    encounter: source,
    mapState: null,
    heroState: null,
    marks,
    swapped,
    maps: new Map(),
    heroes: new Map()
  });
  const seats = castSeats(source.teams, swapped);
  return {
    encounterId: source.id,
    ...series,
    teams: {
      a: { id: seats.a?.id, teamId: seats.a?.team_id },
      b: { id: seats.b?.id, teamId: seats.b?.team_id }
    }
  } as unknown as Parameters<typeof markFor>[0];
}

describe("+1 map", () => {
  it("scores the current map for the team standing on the pressed side", () => {
    const match = onAir({ marks: [{ position: 1, team_id: RED }] });
    expect(markFor(match, "a")).toEqual({ encounter_id: 1, position: 2, team_id: RED });
    expect(markFor(match, "b")).toEqual({ encounter_id: 1, position: 2, team_id: BLUE });
  });

  it("follows the teams when the caster swaps the sides", () => {
    const match = onAir({ marks: [{ position: 1, team_id: RED }], swapped: true });
    expect(match.score).toEqual({ a: 0, b: 1 });
    expect(markFor(match, "a")).toMatchObject({ position: 2, team_id: BLUE });
    expect(markFor(match, "b")).toMatchObject({ position: 2, team_id: RED });
  });

  it("has nothing to score once the series is won", () => {
    const match = onAir({ marks: [1, 2, 3].map((position) => ({ position, team_id: RED })) });
    expect(markFor(match, "a")).toBeNull();
    expect(lastMarked(match)).toBe(3);
  });
});

describe("undo", () => {
  it("takes back the last mark that no official result has replaced", () => {
    const official = {
      position: 2,
      state: "confirmed",
      map_id: null,
      map: null,
      mode: null,
      result_version: 1,
      teams: [
        { encounter_team_id: 10, slot: 1, score: 2 },
        { encounter_team_id: 20, slot: 2, score: 1 }
      ]
    };
    const marks = [1, 2].map((position) => ({ position, team_id: BLUE }));
    expect(lastMarked(onAir({ marks }))).toBe(2);
    expect(lastMarked(onAir({ marks, games: [official] }))).toBe(1);
    expect(lastMarked(onAir({}))).toBeNull();
  });
});

describe("what goes on in a match", () => {
  it.each([
    [room(), { kind: "waitingBoth" }],
    [room({ readiness: { 10: true } }), { kind: "waiting", team: "Blue" }],
    [room({ phase: "idle", readiness: { 10: true, 20: true } }), { kind: "ready" }],
    [room({ phase: "map" }), { kind: "maps" }],
    [room({ phase: "hero", hero: { current_round: 2 } }), { kind: "bans", map: 2 }],
    [room({ phase: "report", games: { confirmed: 1, disputed: 0 } }), { kind: "playing", map: 2 }],
    [room({ phase: "report", games: { confirmed: 1, disputed: 1 } }), { kind: "disputed" }]
  ])("reads the room %#", (row, stage) => {
    expect(matchStage(encounter(), row)).toEqual(stage);
  });

  it("goes by the match itself when it has no room, and by a finished match whatever the room says", () => {
    const teams = [seat(1, RED, "Red", 2), seat(2, BLUE, "Blue", 0)];
    expect(matchStage(encounter(), undefined)).toEqual({ kind: "upcoming" });
    expect(matchStage(encounter({ is_live: true, teams }), undefined)).toEqual({ kind: "score", score: "2:0" });
    expect(matchStage(encounter({ status: "completed", teams }), undefined)).toEqual({ kind: "done", score: "2:0" });
  });
});

describe("the list of matches", () => {
  it("leads with what is played or ready, folds the finished and refuses an unknown opponent", () => {
    const { open, finished } = groupMatches(
      [
        encounter({ id: 1, status: "completed" }),
        encounter({ id: 2 }),
        encounter({ id: 3 }),
        encounter({ id: 4, round: 2, teams: [seat(1, RED, "Red")] }),
        encounter({ id: 5, round: 3, teams: [] }),
        encounter({ id: 6, slot_count: 8 })
      ],
      [room({ encounter_id: 2 }), room({ encounter_id: 3, phase: "hero" })],
      (round) => `R${round}`
    );
    expect(finished.map(({ id }) => id)).toEqual([1]);
    expect(open.map((group) => [group.heading, group.matches.map(({ id }) => id)])).toEqual([
      ["R1", [3, 2]],
      ["R2", [4]]
    ]);
    expect(open[1].matches[0]).toMatchObject({ names: ["Red", null], selectable: false });
  });

  it.each(["single_elimination", "double_elimination", "round_robin"])(
    "lists a duel without a round under its stage (%s)",
    (stage_type) => {
      const stage = { id: 1, name: "Showmatch", order: 1, stage_type };
      const { open, finished } = groupMatches(
        [
          encounter({ id: 1, stage, round: 0 }),
          encounter({ id: 2, stage, round: 1 }),
          encounter({ id: 3, stage, round: 0, status: "completed" })
        ],
        [],
        (round) => `R${round}`
      );
      expect(open.map((group) => [group.heading, group.matches.map(({ id }) => id)])).toEqual([
        ["Showmatch", [1]],
        ["R1", [2]]
      ]);
      expect(finished.map(({ id }) => id)).toEqual([3]);
    }
  );

  it("offers running tournaments first and never a hidden one", () => {
    const tournament = (id: number, status: string, day: number, is_hidden = false) => ({
      id,
      status,
      is_hidden,
      start_date: new Date(2026, 0, day)
    });
    const list = [
      tournament(1, "completed", 9),
      tournament(2, "live", 1),
      tournament(3, "live", 5, true),
      tournament(4, "live", 3)
    ] as unknown as Parameters<typeof selectableTournaments>[0];
    expect(selectableTournaments(list).map(({ id }) => id)).toEqual([4, 2, 1]);
  });
});

describe("scene buttons", () => {
  const obs = {
    scene: null,
    scenes: ["match" as const],
    streaming: false,
    replay: false,
    level: 4,
    live: false,
    seen_at: ""
  };
  it("name what is missing: OBS, its permission, the scene", () => {
    expect(sceneBlock(null, "match")).toBe("offline");
    expect(sceneBlock({ ...obs, level: 3 }, "match")).toBe("access");
    expect(sceneBlock(obs, "pause")).toBe("missing");
    expect(sceneBlock(obs, "match")).toBeNull();
  });

  it("need nothing of an OBS that has the layer: it shows whatever was asked for last", () => {
    const layer = { ...obs, scenes: [], level: 1, live: true };
    expect(sceneBlock(layer, "teams")).toBeNull();
    expect([tellsScene(layer), shownScene(layer, { scene: "teams" })]).toEqual([true, "teams"]);
    // Beside the old scenes, which OBS switches itself, the layer still has the last word.
    expect(shownScene({ ...layer, scene: "pause", level: 4 }, { scene: "teams" })).toBe("teams");
  });
});

describe("the planned start", () => {
  const at = (scheduled_at: string | null, overrides: object = {}) => encounter({ scheduled_at, ...overrides });
  it("is of the first match nobody has begun", () => {
    const [played, first, second] = ["16:00", "18:00", "19:00"].map((time) => `2026-01-01T${time}:00Z`);
    const matches = [
      at(second),
      at(first),
      at(null),
      at(played, { status: "completed" }),
      at(played, { is_live: true })
    ];
    expect(plannedStart(matches)).toBe(Date.parse(first));
    expect(plannedStart([at(null)])).toBeNull();
  });
});
