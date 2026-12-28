// The tournament's rules as one document. The rows it is read from belong to finished and running tournaments, so what
// is pinned: a saved tournament opens with its own rules and maps, saving it writes the same matches back, and an
// exception never leaks to a round it was not made for.
import { describe, expect, it } from "vitest";

import type { PickBanConfig, PickBanRound } from "@/types/tournament.types";

import {
  WHOLE_TOURNAMENT,
  addScope,
  autofillCells,
  cellsOf,
  copyPlan,
  fewestOffered,
  groupByRules,
  ignoredExceptions,
  pasteMaps,
  planConfigs,
  readPlan,
  removeScope,
  roundScope,
  rulesAt,
  scopeKey,
  setRules,
  suggestPool,
  withCells,
  type PlanContext,
  type PlanMap,
  type PreGamePlan
} from "./pre-game-plan";
import {
  heroCore,
  mapCore,
  rulesSignature,
  type HeroRules,
  type MapRules,
  type RulesCore
} from "./pre-game-rules";

const SWISS = 10;
const PLAYOFFS = 20;
const LOBBY = 30;

const round = (
  stage_id: number,
  number: number,
  best_of: number,
  third_place = false
): PickBanRound => ({
  stage_id,
  round: number,
  third_place,
  best_of
});
const ROUNDS = [
  round(SWISS, 1, 2),
  round(SWISS, 2, 2),
  round(PLAYOFFS, 1, 3),
  round(PLAYOFFS, 2, 3, true),
  round(PLAYOFFS, 2, 5)
];
const [SWISS_1, SWISS_2, SEMI, BRONZE, FINAL] = ROUNDS;

const context: PlanContext = {
  rounds: ROUNDS,
  lobbyStageIds: [LOBBY],
  heroIds: [901, 902, 903],
  groupOf: () => null
};

const byRound = (values: Partial<MapRules> = {}): MapRules => ({
  format: "rounds",
  opener: "result_loser_first",
  timer: 60,
  noReturn: false,
  start: "pick",
  newMode: false,
  items: [],
  own: null,
  ...values
});
const turns = (values: Partial<HeroRules> = {}): HeroRules => ({
  format: "turns",
  opener: "result_loser_first",
  timer: 60,
  bans: 1,
  roleLimit: false,
  noRepeat: false,
  freshBans: false,
  firstMap: null,
  items: null,
  own: null,
  ...values
});

let nextId = 1;
function row(values: Partial<PickBanConfig> & Pick<PickBanConfig, "kind">): PickBanConfig {
  return {
    id: nextId++,
    tournament_id: 1,
    stage_id: null,
    round: null,
    third_place: false,
    mode: "pool",
    first_pick_rule: "higher_seed",
    first_ban_rotation: "fixed",
    ruleset: mapCore(byRound({ format: "list" })).ruleset,
    item_ids: [],
    slots: [],
    ...values
  };
}
/** One round's row the way the old page stored it: the whole rules again, and its groups. */
function roundRow(at: PickBanRound, rules: MapRules, maps: number[][]): PickBanConfig {
  const core = mapCore(rules);
  return row({
    kind: "map",
    stage_id: at.stage_id,
    round: at.round,
    third_place: at.third_place,
    mode: core.mode,
    first_ban_rotation: core.rotation,
    ruleset: core.ruleset,
    slots: slots(maps)
  });
}
const saved = (plan: PreGamePlan): PickBanConfig[] =>
  planConfigs(plan, context).map((input) =>
    row({
      ...input,
      stage_id: input.stage_id ?? null,
      round: input.round ?? null,
      item_ids: input.item_ids ?? [],
      slots: (input.slots ?? []).map((slot, index) => ({
        position: index + 1,
        candidates: slot.candidates,
        reserve_item_id: slot.reserve_item_id ?? null
      }))
    })
  );
const keys = (plan: PreGamePlan) => plan.scopes.map((one) => scopeKey(one.scope));
/** A hero row as saved: the rules and everybody's pool. */
const heroRow = (rules: HeroRules, at: Partial<PickBanConfig> = {}): PickBanConfig => {
  const core = heroCore(rules);
  return row({
    kind: "hero",
    mode: core.mode,
    first_ban_rotation: core.rotation,
    ruleset: core.ruleset,
    item_ids: [901, 902, 903],
    ...at
  });
};
const atRound = (round: PickBanRound) => ({
  stage_id: round.stage_id,
  round: round.round,
  third_place: round.third_place
});
const slots = (groups: number[][]) =>
  groups.map((candidates, index) => ({ position: index + 1, reserve_item_id: null, candidates }));
const cells = (count: number, first = 1) =>
  Array.from({ length: count }, (_, index) => [
    first + index * 3,
    first + index * 3 + 1,
    first + index * 3 + 2
  ]);

describe("opening a saved tournament", () => {
  it("finds the tournament's rules in the copies its rounds hold", () => {
    const plan = readPlan(
      [
        // The flat template the old page left behind: it plays nothing and must not pass for the choice.
        row({ kind: "map", first_ban_rotation: "result_winner_first" }),
        roundRow(SWISS_1, byRound(), cells(2)),
        roundRow(SWISS_2, byRound(), cells(2, 50)),
        roundRow(SEMI, byRound({ timer: null }), cells(3)),
        roundRow(BRONZE, byRound({ timer: null }), cells(3)),
        roundRow(FINAL, byRound({ timer: null }), cells(5))
      ],
      context
    );
    // Three rounds against two: the tournament plays without a clock, and the Swiss stage is the exception.
    expect(keys(plan)).toEqual(["all", String(SWISS)]);
    expect(plan.scopes[0].map).toMatchObject({ format: "rounds", timer: null });
    expect(plan.scopes[1]).toMatchObject({ map: { timer: 60 }, hero: null });
    expect(plan.cells[scopeKey(roundScope(SWISS_2))].map((cell) => cell.maps)).toEqual(
      cells(2, 50)
    );
  });

  it("names a single round that drifted, not its stage", () => {
    const plan = readPlan(
      [
        roundRow(SWISS_1, byRound(), cells(2)),
        roundRow(SWISS_2, byRound({ noReturn: true }), cells(2)),
        roundRow(SEMI, byRound(), cells(3)),
        roundRow(BRONZE, byRound(), cells(3))
      ],
      context
    );
    expect(keys(plan)).toEqual(["all", `${SWISS}:2`]);
  });

  it("keeps a wide pool only while a round still plays by it", () => {
    const pool = row({ kind: "map", item_ids: [1, 2, 3, 4, 5] });
    const all = ROUNDS.map((one) => roundRow(one, byRound(), cells(one.best_of)));
    expect(readPlan([pool, ...all], context).scopes[0].map?.format).toBe("rounds");
    const some = readPlan([pool, ...all.slice(0, 2)], context);
    expect(some.scopes[0].map).toMatchObject({ format: "list", items: [1, 2, 3, 4, 5] });
    expect(keys(some)).toEqual(["all", String(SWISS)]);
  });

  it("does not make the rules of one round everybody's", () => {
    const rows = [
      ...ROUNDS.map((one) => roundRow(one, byRound(), cells(one.best_of))),
      heroRow(turns({ bans: 2 }), atRound(FINAL))
    ];
    const plan = readPlan(rows, context);
    expect(plan.scopes[0].hero).toBeNull();
    expect(rulesAt(plan, "hero", roundScope(FINAL)).rules?.bans).toBe(2);
    const heroes = planConfigs(plan, context).filter((one) => one.kind === "hero");
    expect(heroes.map((one) => [one.stage_id, one.round, one.third_place])).toEqual([
      [PLAYOFFS, 2, false]
    ]);
  });

  it("takes the first filled rounds for the start of a table, which opens no other room", () => {
    const plan = readPlan([roundRow(SWISS_1, byRound(), cells(2))], context);
    expect(plan.scopes).toMatchObject([{ map: { format: "rounds" }, hero: null }]);
    expect(planConfigs(plan, context).filter((one) => (one.slots ?? []).length > 0)).toHaveLength(
      1
    );
  });

  it("ignores a stage's rules without maps while its rounds play the tournament's list", () => {
    const plan = readPlan(
      [
        row({ kind: "map", item_ids: [1, 2, 3, 4, 5] }),
        row({ kind: "map", stage_id: SWISS, mode: "slots", ruleset: mapCore(byRound()).ruleset })
      ],
      context
    );
    expect(keys(plan)).toEqual(["all"]);
  });

  it("reads nothing chosen as nothing, and a closed row as a choice", () => {
    expect(readPlan([], context).scopes).toEqual([
      { scope: WHOLE_TOURNAMENT, map: null, hero: null }
    ]);
    const closed = row({ kind: "hero", ruleset: heroCore(turns({ format: "none" })).ruleset });
    expect(readPlan([closed], context).scopes[0].hero?.format).toBe("none");
  });
});

describe("saving", () => {
  const filled = (): PreGamePlan => ({
    scopes: [{ scope: WHOLE_TOURNAMENT, map: byRound(), hero: turns() }],
    cells: Object.fromEntries(
      ROUNDS.map((one) => [
        scopeKey(roundScope(one)),
        cells(one.best_of).map((maps) => ({ maps, reserve: null }))
      ])
    ),
    kept: []
  });

  it("writes rules once per scope and maps once per round, and reads the same plan back", () => {
    const plan = filled();
    const rows = planConfigs(plan, context);
    expect(
      rows.map((one) => [
        one.kind,
        one.stage_id,
        one.round,
        one.slots?.length,
        one.item_ids?.length
      ])
    ).toEqual([
      ["hero", null, null, 0, 3],
      ["map", null, null, 0, 0],
      ["map", SWISS, 1, 2, 0],
      ["map", SWISS, 2, 2, 0],
      ["map", PLAYOFFS, 1, 3, 0],
      ["map", PLAYOFFS, 2, 3, 0],
      ["map", PLAYOFFS, 2, 5, 0]
    ]);
    expect(readPlan(saved(plan), context)).toEqual(plan);
  });

  it("gives every round its own scope's rules", () => {
    let plan = addScope(filled(), roundScope(FINAL));
    plan = setRules(plan, "map", roundScope(FINAL), byRound({ timer: 180 }));
    const timerAt = (at: PickBanRound) =>
      planConfigs(plan, context).find(
        (one) =>
          one.kind === "map" &&
          one.stage_id === at.stage_id &&
          one.round === at.round &&
          one.third_place === at.third_place
      )?.ruleset.timer_seconds;
    expect(ROUNDS.map(timerAt)).toEqual([60, 60, 60, 60, 180]);
    expect(rulesAt(plan, "map", roundScope(BRONZE)).rules?.timer).toBe(60);
    expect(readPlan(saved(plan), context).scopes).toEqual(plan.scopes);
    expect(removeScope(plan, roundScope(FINAL))).toEqual(filled());
  });

  it("saves a half-filled table: started rounds as they are, untouched ones not at all", () => {
    const plan = filled();
    plan.cells = {
      [scopeKey(roundScope(SWISS_1))]: [
        { maps: [1, 2, 3], reserve: null },
        { maps: [], reserve: null }
      ]
    };
    const rounds = planConfigs(plan, context).filter((one) => one.round != null);
    expect(rounds).toHaveLength(1);
    expect(rounds[0].slots?.map((slot) => slot.candidates)).toEqual([[1, 2, 3], []]);
    expect(readPlan(saved(plan), context)).toEqual(plan);
  });

  it("does not let a shared pool play the empty rounds of an exception", () => {
    let plan: PreGamePlan = {
      scopes: [
        { scope: WHOLE_TOURNAMENT, map: byRound({ format: "loser", items: [1, 2, 3] }), hero: null }
      ],
      cells: {},
      kept: []
    };
    const swiss = { stageId: SWISS, round: null, thirdPlace: false };
    plan = setRules(addScope(plan, swiss), "map", swiss, byRound());
    const rows = planConfigs(plan, context);
    expect(
      rows
        .filter((one) => one.round != null)
        .map((one) => one.slots?.map((slot) => slot.candidates))
    ).toEqual([
      [[], []],
      [[], []]
    ]);
    const back = readPlan(saved(plan), context);
    expect(keys(back)).toEqual(["all", String(SWISS)]);
    expect(rulesAt(back, "map", roundScope(SWISS_1)).rules?.format).toBe("rounds");
    expect(rulesAt(back, "map", roundScope(SEMI)).rules?.format).toBe("loser");
  });

  it("does not close the empty rounds of an exception under a tournament without a map pick", () => {
    const swiss = { stageId: SWISS, round: null, thirdPlace: false };
    const none: PreGamePlan = {
      scopes: [{ scope: WHOLE_TOURNAMENT, map: byRound({ format: "none" }), hero: null }],
      cells: {},
      kept: []
    };
    const plan = setRules(addScope(none, swiss), "map", swiss, byRound());
    const rounds = planConfigs(plan, context).filter((one) => one.round != null);
    expect(rounds.map((one) => [one.stage_id, one.slots?.length])).toEqual([
      [SWISS, 2],
      [SWISS, 2]
    ]);
  });

  it("keeps maps shared by a stage where they are, and gives an edited round its own", () => {
    const shared = row({
      kind: "map",
      stage_id: SWISS,
      mode: "slots",
      ruleset: mapCore(byRound()).ruleset,
      first_ban_rotation: "result_loser_first",
      slots: slots(cells(2))
    });
    const plan = readPlan([shared], context);
    expect(cellsOf(plan, SWISS_2).map((cell) => cell.maps)).toEqual(cells(2));
    const rowsOf = (one: PreGamePlan) =>
      planConfigs(one, context).flatMap((input) =>
        input.slots?.length ? [[input.stage_id, input.round, input.slots.length]] : []
      );
    expect(rowsOf(plan)).toEqual([[SWISS, null, 2]]);

    const [first, second] = cellsOf(plan, SWISS_2);
    const edited = {
      ...plan,
      cells: withCells(plan, SWISS_2, [first, { ...second, maps: [7, 8] }])
    };
    expect(cellsOf(edited, SWISS_1).map((cell) => cell.maps)).toEqual(cells(2));
    expect(rowsOf(edited)).toEqual(
      expect.arrayContaining([
        [SWISS, null, 2],
        [SWISS, 2, 2]
      ])
    );
    // Cleared by hand, a round must not fall back to the shared maps.
    const cleared = {
      ...plan,
      cells: withCells(plan, SWISS_2, [
        { ...first, maps: [] },
        { ...second, maps: [] }
      ])
    };
    expect(cellsOf(readPlan(saved(cleared), context), SWISS_2).map((cell) => cell.maps)).toEqual([
      [],
      []
    ]);
  });

  it("keeps the maps of a series that got shorter", () => {
    const plan = readPlan([roundRow(SEMI, byRound(), cells(5))], context);
    const table = cellsOf(plan, SEMI);
    expect(table).toHaveLength(3);
    table[0] = { ...table[0], maps: [90, 91] };
    const written = planConfigs({ ...plan, cells: withCells(plan, SEMI, table) }, context).find(
      (one) => one.round === 1
    );
    expect(written?.slots?.map((slot) => slot.candidates)).toEqual([
      [90, 91],
      ...cells(5).slice(1)
    ]);
  });

  it("keeps a reserve that waits for its map's candidates", () => {
    const stored = roundRow(SEMI, byRound(), [[], [1, 2], []]);
    stored.slots[0].reserve_item_id = 9;
    const empty = roundRow(BRONZE, byRound(), [[]]);
    empty.slots[0].reserve_item_id = 8;
    const written = planConfigs(readPlan([stored, empty], context), context).filter(
      (one) => one.round != null
    );
    expect(written.map((one) => one.slots?.map((slot) => slot.reserve_item_id))).toEqual([
      [9, null, null],
      [8]
    ]);
  });

  it("passes hero pools of their own per map through", () => {
    const stored = heroRow(turns(), {
      mode: "slots",
      item_ids: [],
      slots: slots([[901], [902, 903]])
    });
    const [written] = planConfigs(readPlan([stored], context), context);
    expect(written).toMatchObject({ kind: "hero", mode: "slots" });
    expect(written.slots?.map((slot) => slot.candidates)).toEqual([[901], [902, 903]]);
  });

  it("writes 'no bans here' for one stage without touching the rest", () => {
    const playoffs = { stageId: PLAYOFFS, round: null, thirdPlace: false };
    const plan = setRules(
      addScope(filled(), playoffs),
      "hero",
      playoffs,
      turns({ format: "none" })
    );
    const heroes = planConfigs(plan, context).filter((one) => one.kind === "hero");
    expect(
      heroes.map((one) => [one.stage_id, one.ruleset.phases.length, one.item_ids?.length])
    ).toEqual([
      [null, 1, 3],
      [PLAYOFFS, 0, 0]
    ]);
    expect(readPlan(saved(plan), context).scopes[1].hero?.format).toBe("none");
  });

  it("keeps the rows of lobby stages and the maps of rounds off the bracket", () => {
    const lobby = row({ kind: "map", stage_id: LOBBY, round: 1, item_ids: [7, 8] });
    const gone = roundRow(round(SWISS, 9, 2), byRound(), cells(2));
    const plan = readPlan(
      [lobby, gone, ...ROUNDS.map((one) => roundRow(one, byRound(), cells(one.best_of)))],
      context
    );
    const rows = planConfigs(plan, context);
    expect(rows.find((one) => one.stage_id === LOBBY)).toMatchObject({
      round: 1,
      item_ids: [7, 8]
    });
    expect(rows.find((one) => one.round === 9)?.slots).toHaveLength(2);
  });
});

// Any mix of rows a tournament can have collected: whatever the page makes of them, no match may change by opening
// and saving it, nor by editing something else.
describe("saving what was saved before", () => {
  function randomFrom(seed: number) {
    let state = seed * 2654435761;
    return () => {
      state = Math.imul(state ^ (state >>> 15), 2246822519) + 0x6d2b79f5;
      return ((state ^ (state >>> 13)) >>> 0) / 2 ** 32;
    };
  }
  const levels = (at: PickBanRound) => [
    [at.stage_id, at.round, at.third_place],
    [at.stage_id, null, false],
    [null, null, false]
  ];
  const decides = (one: PickBanConfig) =>
    one.ruleset.phases.length === 0 || one.item_ids.length > 0 || one.slots.length > 0;
  /** What the server's `pick_config` gives the round's room, or null when it has nothing to play. */
  function played(rows: PickBanConfig[], kind: PickBanConfig["kind"], at: PickBanRound) {
    const row = levels(at)
      .flatMap(
        (level) =>
          rows.find(
            (one) =>
              one.kind === kind &&
              [one.stage_id, one.round, one.third_place].join() === level.join()
          ) ?? []
      )
      .find(decides);
    if (
      row == null ||
      (row.slots.length > 0 && row.slots.every((slot) => slot.candidates.length === 0))
    )
      return null;
    return {
      rules:
        row.ruleset.phases.length === 0
          ? "closed"
          : rulesSignature(
              { mode: row.mode, rotation: row.first_ban_rotation, ruleset: row.ruleset },
              kind
            ),
      pool: [...row.item_ids].sort().join(),
      slots: row.slots.map((slot) => slot.candidates)
    };
  }
  function randomRows(random: () => number): PickBanConfig[] {
    const pick = <Item>(items: readonly Item[]): Item => items[Math.floor(random() * items.length)];
    const scopes = [
      { stage_id: null, round: null, third_place: false },
      { stage_id: SWISS, round: null, third_place: false },
      { stage_id: PLAYOFFS, round: null, third_place: false },
      ...ROUNDS.map(atRound)
    ];
    const some = () =>
      cells(pick([2, 3, 5]), pick([1, 20])).map((cell) => (random() < 0.2 ? [] : cell));
    return scopes.flatMap((at) => {
      const timer = pick([60, 90]);
      const map = {
        slots: () => ({ core: mapCore(byRound({ timer })), slots: slots(some()) }),
        bare: () => ({ core: mapCore(byRound({ timer })) }),
        list: () => ({
          core: mapCore(byRound({ format: "list", timer })),
          item_ids: pick([
            [1, 2, 3, 4, 5],
            [7, 8, 9]
          ])
        }),
        listless: () => ({ core: mapCore(byRound({ format: "list", timer })) }),
        closed: () => ({ core: mapCore(byRound({ format: "none" })) })
      };
      const hero = {
        everyone: () => ({ core: heroCore(turns({ timer })), item_ids: [901, 902, 903] }),
        some: () => ({ core: heroCore(turns({ timer })), item_ids: [901, 902] }),
        bare: () => ({ core: heroCore(turns({ timer })) }),
        slots: () => ({
          core: { ...heroCore(turns({ timer })), mode: "slots" as const },
          slots: slots([[901], [902, 903]])
        }),
        closed: () => ({ core: heroCore(turns({ format: "none" })) })
      };
      const rowOf = (
        kind: "map" | "hero",
        { core, ...pool }: { core: RulesCore; slots?: PickBanConfig["slots"]; item_ids?: number[] }
      ) =>
        row({
          kind,
          ...at,
          mode: core.mode,
          first_ban_rotation: core.rotation,
          ruleset: core.ruleset,
          ...pool
        });
      return [
        ...(random() < 0.45
          ? [rowOf("map", map[pick(["slots", "bare", "list", "listless", "closed"])]())]
          : []),
        ...(random() < 0.45
          ? [rowOf("hero", hero[pick(["everyone", "some", "bare", "slots", "closed"])]())]
          : [])
      ];
    });
  }

  const CASES = Array.from({ length: 400 }, (_, index) => index + 1);
  const story = (rows: PickBanConfig[]) =>
    ROUNDS.map((at) => ({
      at: scopeKey(roundScope(at)),
      map: played(rows, "map", at),
      hero: played(rows, "hero", at)
    }));

  it("changes no match when nothing was edited", () => {
    for (const seed of CASES) {
      const rows = randomRows(randomFrom(seed));
      expect({ seed, matches: story(saved(readPlan(rows, context))) }).toEqual({
        seed,
        matches: story(rows)
      });
    }
  });

  it("changes only the round whose rules were edited, and keeps its maps", () => {
    for (const seed of CASES) {
      const random = randomFrom(seed);
      const rows = randomRows(random);
      const at = ROUNDS[Math.floor(random() * ROUNDS.length)];
      let plan = readPlan(rows, context);
      const { rules } = rulesAt(plan, "map", roundScope(at));
      if (rules == null || rules.format === "none") continue;
      const own = scopeKey(roundScope(at));
      const edited = { ...rules, timer: 15 };
      plan = setRules(addScope(plan, roundScope(at)), "map", roundScope(at), edited);
      const [before, after] = [story(rows), story(saved(plan))];
      expect({ seed, matches: after.filter((one) => one.at !== own) }).toEqual({
        seed,
        matches: before.filter((one) => one.at !== own)
      });
      const [was, is] = [before, after].map((matches) => matches.find((one) => one.at === own));
      expect({ seed, ...is }).toEqual({
        seed,
        ...was,
        map: was?.map == null ? null : { ...was.map, rules: rulesSignature(mapCore(edited), "map") }
      });
    }
  });
});

const MAPS: PlanMap[] = [
  ["Ilios", "Control"],
  ["Lijiang Tower", "Control"],
  ["Oasis", "Control"],
  ["Nepal", "Control"],
  ["King’s Row", "Hybrid"],
  ["Midtown", "Hybrid"],
  ["Paraíso", "Hybrid"],
  ["Watchpoint: Gibraltar", "Escort"],
  ["Route 66", "Escort"],
  ["Dorado", "Escort"],
  ["Aatlis", "Flashpoint"]
].map(([name, group], index) => ({
  id: index + 1,
  name,
  group,
  aliases: name === "Midtown" ? ["Мидтаун"] : []
}));
const mapsPlan = (table: PreGamePlan["cells"] = {}): PreGamePlan => ({
  scopes: [{ scope: WHOLE_TOURNAMENT, map: byRound(), hero: null }],
  cells: table,
  kept: []
});

describe("filling the table", () => {
  it("gives each map of a series its own mode and three maps, and leaves chosen cells alone", () => {
    const chosen = { maps: [1, 5], reserve: 9 };
    const table = autofillCells(
      mapsPlan({ [scopeKey(roundScope(SWISS_1))]: [chosen, { maps: [], reserve: null }] }),
      ROUNDS,
      MAPS,
      () => 0.5
    );
    expect(table[scopeKey(roundScope(SWISS_1))][0]).toEqual(chosen);
    for (const one of ROUNDS) {
      const row = table[scopeKey(roundScope(one))];
      expect(row).toHaveLength(one.best_of);
      const modes = row.slice(one === SWISS_1 ? 1 : 0).map((cell) => {
        const groups = new Set(cell.maps.map((id) => MAPS[id - 1].group));
        expect(cell.maps).toHaveLength(3);
        expect(groups.size).toBe(1);
        return [...groups][0];
      });
      // Three modes have enough maps, so a Bo5 has to repeat two of them; a shorter series repeats none.
      expect(new Set(modes).size).toBe(Math.min(modes.length, 3));
    }
  });

  it("finishes a started cell in the mode it was started in", () => {
    const key = scopeKey(roundScope(SWISS_1));
    const table = autofillCells(
      mapsPlan({ [key]: [{ maps: [8], reserve: null }] }),
      [SWISS_1],
      MAPS,
      () => 0.1
    );
    expect(table[key][0].maps[0]).toBe(8);
    expect(new Set(table[key][0].maps)).toEqual(new Set([8, 9, 10]));
  });

  it("does not offer a cell its own reserve", () => {
    const key = scopeKey(roundScope(SWISS_1));
    const table = autofillCells(
      mapsPlan({ [key]: [{ maps: [8], reserve: 9 }] }),
      [SWISS_1],
      MAPS,
      () => 0.1
    );
    expect(table[key][0]).toEqual({ maps: [8, 10], reserve: 9 });
  });

  it("fills only rounds that take their maps from the table", () => {
    const playoffs = { stageId: PLAYOFFS, round: null, thirdPlace: false };
    const plan = setRules(
      addScope(mapsPlan(), playoffs),
      "map",
      playoffs,
      byRound({ format: "loser" })
    );
    expect(Object.keys(autofillCells(plan, ROUNDS, MAPS))).toEqual([`${SWISS}:1`, `${SWISS}:2`]);
  });

  it("spreads a shared pool over the modes", () => {
    const pool = suggestPool(MAPS, 4, () => 0.3);
    expect(new Set(pool.map((id) => MAPS[id - 1].group)).size).toBe(4);
    expect(suggestPool(MAPS, 99)).toHaveLength(MAPS.length);
  });
});

describe("pasting a regulation", () => {
  const paste = (text: string, from = SWISS_1) => pasteMaps(text, mapsPlan(), from, ROUNDS, MAPS);

  it("reads one line per map, shortened and unaccented names included", () => {
    const result = paste("Карта 1: Ilios / Lijiang / Oasis\n2) Kings Row, Midtown, Paraiso");
    expect(result.cells[scopeKey(roundScope(SWISS_1))].map((cell) => cell.maps)).toEqual([
      [1, 2, 3],
      [5, 6, 7]
    ]);
    expect(result).toMatchObject({ found: 6, unknown: [], rounds: [SWISS_1] });
  });

  it("follows round headings and runs on into the next round", () => {
    const result = paste(
      "Квалификации\nРаунд 2 (Bo2)\nControl: Nepal | Oasis\nWatchpoint: Gibraltar / Route 66\nГруппы, раунд 1:\nIlios, Nepal\nDorado, Route 66"
    );
    expect(result.cells[scopeKey(roundScope(SWISS_2))].map((cell) => cell.maps)).toEqual([
      [4, 3],
      [8, 9]
    ]);
    expect(result.cells[scopeKey(roundScope(SWISS_1))].map((cell) => cell.maps)).toEqual([
      [1, 4],
      [10, 9]
    ]);
    expect(result.unknown).toEqual([]);
    expect(paste("Ilios, Nepal\nDorado, Route 66\nMidtown, Paraíso").rounds).toEqual([
      SWISS_1,
      SWISS_2
    ]);
  });

  it("knows the catalog's other spellings", () => {
    expect(paste("Мидтаун или Dorado").cells[scopeKey(roundScope(SWISS_1))][0].maps).toEqual([
      6, 10
    ]);
  });

  it("names what it did not recognise and keeps the lines in step", () => {
    const result = paste("Ilios, Парайзо\nХанамура / Париж");
    expect(result.unknown).toEqual(["Парайзо", "Ханамура", "Париж"]);
    expect(result.cells[scopeKey(roundScope(SWISS_1))].map((cell) => cell.maps)).toEqual([[1], []]);
  });

  it("leaves out the maps of a round the stage does not have", () => {
    const result = paste("Раунд 9:\nIlios, Nepal\nРаунд 2\nDorado, Route 66");
    expect(result.rounds).toEqual([SWISS_2]);
    expect(result.cells[scopeKey(roundScope(SWISS_1))]).toBeUndefined();
    expect(result.unknown).toEqual(["Раунд 9"]);
  });

  it("reads columns copied from a spreadsheet, numbered or not", () => {
    const result = paste("Раунд №2:\n1\tIlios\tNepal\n№ 2.  Dorado   или\tRoute 66");
    expect(result.cells[scopeKey(roundScope(SWISS_2))].map((cell) => cell.maps)).toEqual([
      [1, 4],
      [10, 9]
    ]);
    expect(result.unknown).toEqual([]);
  });

  it("stops at the end of the stage", () => {
    const lines = Array.from({ length: 6 }, () => "Ilios, Nepal").join("\n");
    expect(paste(lines).rounds).toEqual([SWISS_1, SWISS_2]);
  });
});

describe("what a scope reaches", () => {
  it("counts the maps left to ban from after the bans before", () => {
    const table = {
      [scopeKey(roundScope(SWISS_1))]: [
        [1, 2, 3],
        [1, 4, 5]
      ].map((maps) => ({ maps, reserve: null }))
    };
    const plan = mapsPlan(table);
    expect(fewestOffered(plan, [SWISS_1])).toBe(3);
    expect(
      fewestOffered(setRules(plan, "map", WHOLE_TOURNAMENT, byRound({ noReturn: true })), [SWISS_1])
    ).toBe(2);
    expect(fewestOffered(plan, [SEMI])).toBeUndefined();
  });

  it("names the exceptions whose empty list would give way to the common rules", () => {
    const list = byRound({ format: "list" });
    const playoffs = { stageId: PLAYOFFS, round: null, thirdPlace: false };
    const none = {
      scopes: [{ scope: WHOLE_TOURNAMENT, map: null, hero: null }],
      cells: {},
      kept: []
    };
    const alone = setRules(addScope(none, playoffs), "map", playoffs, list);
    expect(ignoredExceptions(alone, planConfigs(alone, context))).toEqual([]);
    const under = setRules(alone, "map", WHOLE_TOURNAMENT, { ...list, items: [1, 2, 3] });
    expect(ignoredExceptions(under, planConfigs(under, context))).toEqual([playoffs]);
  });
});

describe("telling the rules", () => {
  it("groups the rounds by the rules they play, the common ones first", () => {
    const swiss = { stageId: SWISS, round: null, thirdPlace: false };
    let plan = setRules(addScope(mapsPlan(), swiss), "hero", swiss, turns());
    plan = setRules(
      addScope(plan, roundScope(FINAL)),
      "map",
      roundScope(FINAL),
      byRound({ timer: 180 })
    );
    expect(
      groupByRules(plan, ROUNDS).map((one) => [
        scopeKey(one.scope),
        one.map?.timer,
        one.hero?.bans,
        one.rounds
      ])
    ).toEqual([
      ["all", 60, undefined, [SEMI, BRONZE]],
      [String(SWISS), 60, 1, [SWISS_1, SWISS_2]],
      [scopeKey(roundScope(FINAL)), 180, undefined, [FINAL]]
    ]);
    expect(groupByRules(plan, [])).toMatchObject([{ scope: WHOLE_TOURNAMENT, rounds: [] }]);
  });
});

describe("copying a past tournament", () => {
  const source = (): PreGamePlan => ({
    scopes: [
      { scope: WHOLE_TOURNAMENT, map: byRound({ timer: 90 }), hero: turns({ items: [1, 2] }) },
      {
        scope: { stageId: 1, round: 2, thirdPlace: false },
        map: byRound({ timer: 30 }),
        hero: null
      },
      { scope: { stageId: 3, round: null, thirdPlace: false }, map: null, hero: turns({ bans: 3 }) }
    ],
    cells: {
      "1:1": [
        { maps: [1, 2], reserve: null },
        { maps: [3, 4], reserve: null },
        { maps: [5, 6], reserve: null }
      ],
      "2:1": [{ maps: [7, 8], reserve: null }]
    },
    kept: []
  });
  const from = { stageIds: [1, 2, 3], rounds: [round(1, 1, 3), round(1, 2, 3), round(2, 1, 3)] };
  const to = { stageIds: [SWISS, PLAYOFFS], rounds: ROUNDS };

  it("matches stages and rounds by their place and drops what has no counterpart", () => {
    const kept = planConfigs({ ...mapsPlan(), scopes: [] }, context);
    const copy = copyPlan(source(), from, { ...mapsPlan(), kept }, to);
    expect(keys(copy)).toEqual(["all", `${SWISS}:2`]);
    expect(copy.scopes[1].map?.timer).toBe(30);
    // A list of heroes is the heroes of that day; the copy takes everyone.
    expect(copy.scopes[0].hero?.items).toBeNull();
    expect(copy.cells[scopeKey(roundScope(SWISS_1))]).toHaveLength(2);
    expect(copy.cells[scopeKey(roundScope(SEMI))]).toEqual([{ maps: [7, 8], reserve: null }]);
    expect(copy.cells[scopeKey(roundScope(FINAL))]).toBeUndefined();
    expect(copy.kept).toBe(kept);
  });
});
