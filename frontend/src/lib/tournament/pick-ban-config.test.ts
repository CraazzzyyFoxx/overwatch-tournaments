import { describe, expect, it } from "vitest";

import type { PickBanCondition, PickBanRuleset, Stage } from "@/types/tournament.types";

import {
  appendMove,
  duplicatePhase,
  emptyRuleset,
  hasNoRepeatBans,
  relocateMove,
  setNoRepeatBans,
  parseRulesetJson,
  roundBestOf,
  stageRoundOptions,
  updateStep,
} from "@/lib/tournament/pick-ban-config";

/** The 2026-10-03 anti-one-trick ruleset (plan §12), trimmed to one phase. */
const BLIND_RULESET: PickBanRuleset = {
  version: 2,
  timer_seconds: 90,
  on_timeout: "random_fill",
  phases: [
    {
      id: "map1",
      name: "Map 1",
      when: { type: "map_index", params: { op: "==", value: 1 } },
      pool_filter: {},
      generator: null,
      steps: [
        {
          id: "blind2",
          action: "ban",
          actors: "both",
          count: 2,
          min: null,
          blind: true,
          target: null,
          lifetime: 1,
          timer_seconds: null,
          on_timeout: null,
          dispute: { enabled: true, max: 1 },
          eligible: {},
          constraints: [],
        },
      ],
    },
  ],
};

function stage(overrides: Partial<Stage> = {}): Stage {
  return {
    id: 10,
    tournament_id: 84,
    name: "Playoffs",
    description: null,
    stage_type: "single_elimination",
    max_rounds: 3,
    order: 1,
    node_id: 1,
    status: "live",
    ranking_preset: null,
    tiebreak_order: null,
    scoring: { win: null, draw: null, loss: null },
    swiss_bye_points: null,
    swiss_qualify_wins: null,
    swiss_eliminate_losses: null,
    de_grand_final_type: "no_reset",
    seed_ranking: "slot",
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    ffa_scoring: { placement_points: [], score_points: 1, score_label: null },
    challonge_id: null,
    challonge_slug: null,
    items: [],
    ...overrides,
  } as Stage;
}

describe("move strip edits", () => {
  it("keeps ids unique on split, across lanes, and after appending", () => {
    const source = BLIND_RULESET.phases[0];
    const split = duplicatePhase(BLIND_RULESET, source.id);
    const second = split.phases[1];
    const moved = relocateMove(split, source.steps[0].id, second.id, 0);
    expect(moved.phases[0].steps).toEqual([]);
    expect(moved.phases[1].steps[0]).toBe(source.steps[0]);
    expect(moved.phases[1].steps[1].id).not.toBe(source.steps[0].id);
    const added = appendMove(moved, moved.phases[1], "overwatch");
    const ids = added.phases.flatMap((lane) => [lane.id, ...lane.steps.map((step) => step.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("adds the other team's move with the same action", () => {
    const empty = emptyRuleset("hero");
    const first = appendMove(empty, empty.phases[0], "overwatch");
    const withProtect = updateStep(first, "main", first.phases[0].steps[0].id, { action: "protect", lifetime: null });
    const both = appendMove(withProtect, withProtect.phases[0], "overwatch");
    expect(both.phases[0].steps.map(({ action, actors }) => [action, actors])).toEqual([["protect", "first"], ["protect", "second"]]);
  });

  it("keeps a decider last and never repeats a decider or a side pick", () => {
    const opened = appendMove(emptyRuleset("hero"), emptyRuleset("hero").phases[0], "valorant");
    const ban = opened.phases[0].steps[0];
    const side = { ...ban, id: "side", action: "side_pick" as const, lifetime: null };
    const decider = { ...ban, id: "decider", action: "decider" as const, actors: "system" as const, lifetime: null };
    const added = (steps: typeof opened.phases[0]["steps"]) => {
      const lane = { ...opened.phases[0], steps };
      return appendMove({ ...opened, phases: [lane] }, lane, "valorant").phases[0].steps.map(({ action, actors }) => [action, actors]);
    };
    expect(added([ban, side, decider])).toEqual([["ban", "first"], ["side_pick", "first"], ["ban", "second"], ["decider", "system"]]);
    expect(added([decider])).toEqual([["ban", "first"], ["decider", "system"]]);
    expect(added([side])).toEqual([["side_pick", "first"], ["ban", "first"]]);
  });
});

describe("preventing repeat bans", () => {
  const ban = BLIND_RULESET.phases[0].steps[0];
  const filter = { NOT: { type: "banned_by", params: { scope: "series", by: "self" } } };
  const other = { type: "target_role_match", params: {} };
  const one = (eligible: PickBanCondition): PickBanRuleset => ({ ...BLIND_RULESET, phases: [{ ...BLIND_RULESET.phases[0], steps: [{ ...ban, eligible }, { ...ban, id: "protected", action: "protect", eligible: other }] }] });

  it("round-trips an existing condition, even a one-child AND or a disjunction", () => {
    for (const tree of [{}, other, { AND: [other] }, { OR: [other, filter] }]) {
      const original = one(tree as PickBanCondition);
      expect(hasNoRepeatBans(original)).toBe(false);
      const on = setNoRepeatBans(original, true);
      expect(hasNoRepeatBans(on)).toBe(true);
      expect(on.phases[0].steps[1]).toBe(original.phases[0].steps[1]);
      expect(setNoRepeatBans(on, true)).toEqual(on);
      expect(setNoRepeatBans(on, false)).toEqual(original);
    }
  });
  it("requires every ban, ignores non-ban moves, and removes only a matching restriction", () => {
    const saved = one({ AND: [filter, other] });
    expect(hasNoRepeatBans(saved)).toBe(true);
    expect(setNoRepeatBans(saved, false)).toEqual(one(other));
    expect(hasNoRepeatBans({ ...saved, phases: [...saved.phases, ...one(other).phases] })).toBe(false);
    expect(hasNoRepeatBans(emptyRuleset("map"))).toBe(false);
  });
});

describe("pasted JSON", () => {
  it("accepts a ruleset an organizer exported", () => {
    expect(parseRulesetJson(JSON.stringify(BLIND_RULESET))).toEqual(BLIND_RULESET);
  });

  it("refuses text that is not a v2 ruleset, rather than crashing the board", () => {
    expect(parseRulesetJson("not json")).toBeNull();
    expect(parseRulesetJson("[]")).toBeNull();
    expect(parseRulesetJson(JSON.stringify({ version: 1, phases: [] }))).toBeNull();
    expect(parseRulesetJson(JSON.stringify({ version: 2 }))).toBeNull();
    // A phase with no id could never be addressed by a validation issue path.
    expect(parseRulesetJson(JSON.stringify({ version: 2, phases: [{ steps: [] }] }))).toBeNull();
  });
});

describe("scope resolution", () => {
  const playoffs = (best_of: Partial<Stage["best_of"]>, overrides: Partial<Stage> = {}) =>
    stage({
      best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null, ...best_of },
      ...overrides,
    });

  it("takes a stage's rounds from the generated encounters when they exist", () => {
    const rounds = stageRoundOptions(10, [
      { stage_id: 10, round: 2, best_of: 3 },
      { stage_id: 10, round: 1, best_of: 3 },
      { stage_id: 11, round: 9, best_of: 3 },
      { stage_id: 10, round: 2, best_of: 3 },
    ]);

    expect(rounds).toEqual([1, 2]);
  });

  it("is empty before a bracket is generated -- the caller predicts instead of guessing here", () => {
    expect(stageRoundOptions(10, undefined)).toEqual([]);
    expect(stageRoundOptions(10, [])).toEqual([]);
  });

  it("prefers a generated encounter's series length over the stage default", () => {
    expect(roundBestOf(playoffs({ default: 5 }), 1, [{ stage_id: 10, round: 1, best_of: 7 }])).toBe(7);
  });

  it("sizes the final and its third-place match apart -- they share a round, not a scope", () => {
    const round = [
      { stage_id: 10, round: 2, best_of: 5 },
      { stage_id: 10, round: 2, best_of: 3, is_third_place: true },
    ];
    expect(roundBestOf(playoffs({}), 2, round)).toBe(5);
    expect(roundBestOf(playoffs({}), 2, round, { thirdPlace: true })).toBe(3);
    // Before generation the bronze plays its round's own length, never `final`.
    expect(roundBestOf(playoffs({ final: 5 }), 2, [], { thirdPlace: true })).toBe(3);
  });

  // 2026-09-05: a Bo5 grand final was previewed as Bo3, so its slot pool got
  // three map groups instead of five. `best_of.final` only outranks `default`
  // for the round that IS the final, and `round === max_rounds` cannot name it:
  // double elimination's grand final is `upperRounds + 1` off the team count,
  // while `max_rounds` is an independent planning field a new stage defaults
  // to 5. The bracket projection knows which round it is.
  it("gives a double elimination's grand final the length `final` sets", () => {
    const stage = playoffs({ final: 5 }, {
      stage_type: "double_elimination",
      // Four teams in the upper bracket: semifinal, final, then grand final as
      // round 3 -- two short of `max_rounds`.
      max_rounds: 5,
      items: [
        {
          id: 100,
          stage_id: 10,
          name: "Upper bracket",
          type: "bracket",
          order: 0,
          inputs: Array.from({ length: 4 }, (_, index) => ({
            id: 200 + index,
            stage_item_id: 100,
            slot: index + 1,
            input_type: "final",
            team_id: index + 1,
            source_result_id: null,
          })),
        },
      ],
    } as unknown as Partial<Stage>);

    expect(roundBestOf(stage, 3, [])).toBe(5);
    // The rounds before it keep the stage default, and so does the lower bracket.
    expect(roundBestOf(stage, 2, [])).toBe(3);
    expect(roundBestOf(stage, -1, [])).toBe(3);

    // A bronze sharing the grand final's round stores its length under that round's
    // `by_round` key; the projection listed it before the grand final, so the title
    // match read the bronze's Bo3.
    const withBronze = {
      ...stage,
      third_place_match: true,
      best_of: { ...stage.best_of, by_round: { "3": 3 } },
    } as Stage;
    expect(roundBestOf(withBronze, 3, [])).toBe(5);
    expect(roundBestOf(withBronze, 3, [], { thirdPlace: true })).toBe(3);
  });

  it("sizes a Swiss round by the decisive matches it can hold", () => {
    const swiss = playoffs({ swiss_qualify: 5, swiss_eliminate: 7 }, {
      stage_type: "swiss",
      max_rounds: 5,
      swiss_qualify_wins: 3,
      swiss_eliminate_losses: 4,
    });

    expect([1, 2, 3, 4].map((round) => roundBestOf(swiss, round, []))).toEqual([3, 3, 5, 7]);
    // Once paired, the round's own matches say it.
    expect(roundBestOf(swiss, 3, [{ stage_id: 10, round: 3, best_of: 3 }])).toBe(3);
  });

  // A single elimination fed by groups seats nobody until the groups finish, so
  // the projection fell back to `max_rounds` (5) and read the 4-team final
  // (round 2) as an ordinary round: Bo3 groups for a Bo5 final.
  it("sizes a not-yet-seeded single elimination's final from the planned rounds", () => {
    const stage = playoffs({ by_round: { "2": 3 }, final: 5 }, { max_rounds: 5, third_place_match: true });
    const plannedRounds = [1, 2];

    expect(roundBestOf(stage, 2, [], { plannedRounds })).toBe(5);
    expect(roundBestOf(stage, 2, [], { plannedRounds, thirdPlace: true })).toBe(3);
    expect(roundBestOf(stage, 1, [], { plannedRounds })).toBe(3);
  });
});
