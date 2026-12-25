import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import type { CastMapPlayers } from "@/disciplines/types";
import type { CastData } from "@/hooks/cast/useCastData";
import ru from "@/i18n/messages/ru.json";
import type { CastMark } from "@/types/cast.types";
import type { Encounter } from "@/types/encounter.types";
import type { StageType } from "@/types/tournament.types";

import type { CastTranslator } from "./placeholders";
import { castEnding, decidesTournament, resultPlayers, resultWords, type CastResult } from "./result";
import { buildCastSeries } from "./series";

const t = createTranslator({ locale: "ru", messages: ru, namespace: "cast.render" }) as unknown as CastTranslator;

// Participations 501 and 502 are the tournament teams 11 (slot 1) and 12 (slot 2).
const official = (position: number, one: number, two: number) => ({
  position,
  map_id: null,
  state: "confirmed",
  result_version: 1,
  teams: [
    { encounter_team_id: 501, score: one },
    { encounter_team_id: 502, score: two }
  ]
});
/** A log lists its teams in an order of its own. */
const log = (position: number, one: number, two: number) => ({
  id: 900 + position,
  map_index: position,
  map_id: position,
  map: { name: `Map ${position}`, image_path: null, parent: null },
  participants: [
    { encounter_team_id: 502, slot: 2, team_facts: { score: two } },
    { encounter_team_id: 501, slot: 1, team_facts: { score: one } }
  ]
});

function ending({
  games = [],
  logs = [],
  marks = [],
  swapped = false,
  bestOf = 5,
  status = "open",
  standing = [0, 0]
}: {
  games?: ReturnType<typeof official>[];
  logs?: ReturnType<typeof log>[];
  marks?: CastMark[];
  swapped?: boolean;
  bestOf?: number;
  status?: string;
  standing?: [number, number];
}) {
  const encounter = {
    best_of: bestOf,
    status,
    games,
    matches: logs,
    teams: [
      { id: 501, slot: 1, team_id: 11, name: "One", score: standing[0] },
      { id: 502, slot: 2, team_id: 12, name: "Two", score: standing[1] }
    ]
  } as unknown as Encounter;
  const series = buildCastSeries({
    encounter,
    mapState: null,
    heroState: null,
    marks,
    swapped,
    maps: new Map(),
    heroes: new Map()
  });
  const teams = swapped ? { a: { id: 502 }, b: { id: 501 } } : { a: { id: 501 }, b: { id: 502 } };
  return castEnding(encounter, { ...series, teams } as unknown as NonNullable<CastData["match"]>);
}

describe("castEnding", () => {
  it("is silent until the first map is over", () => {
    expect(ending({})).toBeNull();
    expect(ending({ logs: [log(1, 3, 1)] })).toBeNull();
  });

  it("tells the last map while the series goes on, with that map's log and no earlier one", () => {
    const one = ending({ games: [official(1, 3, 1)], logs: [log(1, 3, 1)] });
    expect(one).toMatchObject({ kind: "map", game: { position: 1 }, winner: "a", score: { a: 3, b: 1 }, log: { id: 901 } });
    const two = ending({ games: [official(1, 3, 1), official(2, 0, 2)], logs: [log(1, 3, 1)] });
    expect(two).toMatchObject({ kind: "map", game: { position: 2 }, winner: "b", log: null });
  });

  it("takes the score of a marked map from its log, on the right sides, only when both name one winner", () => {
    const marks = [{ position: 1, team_id: 11 }];
    expect(ending({ marks })).toMatchObject({ kind: "map", winner: "a", score: null });
    expect(ending({ marks, logs: [log(1, 3, 1)] })).toMatchObject({ winner: "a", score: { a: 3, b: 1 } });
    expect(ending({ marks, logs: [log(1, 3, 1)], swapped: true })).toMatchObject({ winner: "b", score: { a: 1, b: 3 } });
    expect(ending({ marks, logs: [log(1, 1, 3)] })).toMatchObject({ winner: "a", score: null });
    expect(ending({ marks, logs: [log(1, 2, 2)] })).toMatchObject({ winner: "a", score: null });
  });

  it("tells the series once it is decided, by the marks or officially", () => {
    const marks = [1, 2].map((position) => ({ position, team_id: 12 }));
    expect(ending({ bestOf: 3, marks })).toMatchObject({ kind: "series", winner: "b", score: { a: 0, b: 2 } });
    expect(ending({ bestOf: 3, status: "completed", standing: [2, 1], swapped: true })).toMatchObject({
      kind: "series",
      game: null,
      winner: "b",
      score: { a: 1, b: 2 }
    });
  });

  it("names nobody on a draw", () => {
    expect(ending({ games: [official(1, 2, 2)] })).toMatchObject({ kind: "map", winner: null, score: { a: 2, b: 2 } });
    expect(ending({ bestOf: 2, games: [official(1, 2, 0), official(2, 0, 2)] })).toMatchObject({
      kind: "series",
      winner: null,
      score: { a: 1, b: 1 }
    });
  });
});

describe("decidesTournament", () => {
  const stage = (type: StageType, rest = {}) => ({
    id: 9,
    order: 1,
    stage_type: type,
    de_grand_final_type: "no_reset" as "no_reset" | "with_reset",
    ...rest
  });
  const groups = stage("round_robin", { id: 8, order: 0 });
  const match = (id: number, round: number, status = "completed", rest = {}) => ({
    id,
    round,
    status,
    stage_id: 9,
    is_third_place: false,
    ...rest
  });
  const seats = [
    { id: 501, slot: 1 },
    { id: 502, slot: 2 }
  ];
  const decides = (
    played: ReturnType<typeof match>,
    others: ReturnType<typeof match>[],
    stages: ReturnType<typeof stage>[],
    winnerId = 501
  ) => decidesTournament({ sources: [], teams: seats, ...played } as unknown as Encounter, winnerId, stages, [played, ...others]);

  const single = [groups, stage("single_elimination")];
  const semifinals = [match(1, 1), match(2, 1)];

  it("is the final of the last bracket, whoever still plays for the third place", () => {
    expect(decides(match(3, 2, "open"), semifinals, single)).toBe(true);
    const bronze = { is_third_place: true };
    expect(decides(match(3, 2), [...semifinals, match(4, 2, "open", bronze)], single)).toBe(true);
    expect(decides(match(4, 2, "completed", bronze), [...semifinals, match(3, 2)], single)).toBe(false);
  });

  it("is no group match, no semifinal and no final with something left to play", () => {
    expect(decides(match(5, 3, "completed", { stage_id: 8 }), [], [groups])).toBe(false);
    expect(decides(match(1, 1), [match(2, 1), match(3, 2, "open")], single)).toBe(false);
    expect(decides(match(3, 2), [match(1, 1), match(2, 1, "open")], single)).toBe(false);
  });

  it("is nothing while a later or a parallel stage has a winner of its own, or the matches are not read", () => {
    const final = match(3, 2);
    for (const order of [1, 2]) {
      expect(decides(final, semifinals, [...single, stage("single_elimination", { id: 10, order })])).toBe(false);
    }
    expect(decidesTournament({ sources: [], teams: seats, ...final } as unknown as Encounter, 501, single, [])).toBe(false);
  });

  it("waits for the second final the lower bracket's team has just earned", () => {
    const withReset = [groups, stage("double_elimination", { de_grand_final_type: "with_reset" })];
    const bracket = [match(1, 1), match(2, 2), match(3, -1), match(4, -2)];
    // Slot 1 comes from the upper final, slot 2 from the lower one.
    const sources = [
      { encounter_id: 2, source_position: 1, slot: 1 },
      { encounter_id: 4, source_position: 1, slot: 2 }
    ];
    const first = match(5, 3, "completed", { sources });
    expect(decides(first, bracket, withReset, 501)).toBe(true);
    expect(decides(first, bracket, withReset, 502)).toBe(false);
    expect(decides(first, bracket, [groups, stage("double_elimination")], 502)).toBe(true);
    // And the second final itself, both of whose teams come from the first.
    const second = match(6, 4, "completed", {
      sources: [
        { encounter_id: 5, source_position: 1, slot: 2 },
        { encounter_id: 5, source_position: 2, slot: 1 }
      ]
    });
    expect(decides(second, [...bracket, first], withReset, 502)).toBe(true);
    expect(decides(first, [...bracket, second], withReset, 502)).toBe(false);
  });
});

describe("resultPlayers", () => {
  const player = (id: number, encounterTeamId: number, values: object, best = false) => ({
    id,
    encounterTeamId,
    name: `P${id}`,
    heroUrl: null,
    best,
    values
  });
  const read = (players: CastMapPlayers["players"]) =>
    resultPlayers({ columns: ["eliminations", "healing"], players }, { a: { id: 502 }, b: { id: 501 } }, t);

  it("seats the players by their participation and leaves healing empty for who has none", () => {
    const { stats, mvp } = read([
      player(1, 501, { eliminations: 21, healing: 0 }),
      player(2, 502, { eliminations: 28, deaths: 0, damage: 6593.4, healing: 8452 }, true)
    ]);
    expect(stats?.rows.b).toMatchObject([{ id: 1, values: ["21", ""], best: false }]);
    expect(stats?.rows.a).toMatchObject([{ id: 2, values: ["28", "8\u00a0452"], best: true }]);
    expect(mvp).toMatchObject({ side: "a", lines: ["28 устранений", "0 смертей", "8\u00a0452 лечения"] });
  });

  it("tells of damage when that is what the best player did, and of nobody when the site names nobody", () => {
    const hitscan = { eliminations: 1, deaths: 2, damage: 13366, healing: 300 };
    expect(read([player(1, 501, hitscan, true)]).mvp?.lines).toEqual(["1 устранение", "2 смерти", "13\u00a0366 урона"]);
    expect(read([player(1, 501, hitscan)])).toMatchObject({ mvp: null, stats: { rows: { a: [] } } });
    expect(read([player(1, 777, hitscan, true)])).toEqual({ mvp: null, stats: null });
  });
});

describe("resultWords", () => {
  const words = (result: Partial<CastResult>) =>
    resultWords(
      {
        result: { game: null, mvp: null, stats: null, winner: "b", score: { a: 1, b: 3 }, kind: "map", ...result },
        match: { round: "Финал", teams: { a: { name: "One" }, b: { name: "Two" } } },
        tournament: { name: "GNCWINTER2026" }
      } as unknown as CastData,
      t
    );
  const game = { position: 1, mapName: "New Junk City" } as CastResult["game"];

  it("puts the winner's number first", () => {
    expect(words({ game })).toEqual({ winner: "Two", result_title: "Карта 1, New Junk City", result_score: "3:1" });
    expect(words({ kind: "series" }).result_title).toBe("Серия, Финал");
    expect(words({ kind: "champion" }).result_title).toBe("Чемпион GNCWINTER2026");
  });

  it("says a draw instead of a winner, and nothing of a score nobody knows", () => {
    expect(words({ game, winner: null, score: { a: 2, b: 2 } })).toEqual({
      winner: "",
      result_title: "Карта 1, New Junk City, ничья",
      result_score: "2:2"
    });
    expect(words({ game, score: null }).result_score).toBe("");
  });
});
