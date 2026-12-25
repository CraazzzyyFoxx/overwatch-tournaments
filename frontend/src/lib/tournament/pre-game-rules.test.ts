// The format view of pick-ban rules. What an organizer can lose here is their rules: a format must read back as
// itself, a saved ruleset must read as the format it plays like, and anything else must keep its document.
import { describe, expect, it } from "vitest";

import type { PickBanConfig, PickBanPreset, PickBanRuleset } from "@/types/tournament.types";

import saved from "@/test/saved-pick-ban-rules.json";
import {
  chosenCard,
  heroCore,
  heroFormatCards,
  mapCore,
  mapFormatCards,
  ownFromHero,
  ownFromMap,
  readHeroRules,
  readMapRules,
  rulesSignature,
  startHeroRules,
  startMapRules,
  type HeroRules,
  type MapRules,
  type RulesCore
} from "./pre-game-rules";

const asRow = (rules: RulesCore, items: number[] = []) => ({
  mode: rules.mode,
  first_ban_rotation: rules.rotation,
  ruleset: rules.ruleset,
  item_ids: items
});

const map = (values: Partial<MapRules>): MapRules => ({
  format: "rounds",
  opener: "result_loser_first",
  timer: 90,
  noReturn: false,
  start: "pick",
  newMode: false,
  items: [],
  own: null,
  ...values
});

const hero = (values: Partial<HeroRules>): HeroRules => ({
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

describe("a format reads back as itself", () => {
  it.each([
    map({ opener: "alternate" }),
    map({ noReturn: true, timer: null }),
    map({ format: "loser", items: [1, 2] }),
    map({ format: "loser", start: "bans", newMode: true, items: [1, 2] }),
    map({ format: "loser", start: "veto", items: [1, 2] }),
    map({ format: "list", items: [3, 1, 2] })
  ])("maps: $format $start", (rules) => {
    expect(readMapRules(asRow(mapCore(rules), rules.items))).toEqual(rules);
  });

  it.each([
    hero({ opener: "result_winner_first" }),
    hero({ roleLimit: true, noRepeat: true }),
    hero({ bans: 3, roleLimit: true, timer: null }),
    hero({ format: "protect", bans: 2, noRepeat: true }),
    hero({ format: "protect", bans: 3, roleLimit: true }),
    hero({ format: "blind", bans: 2, noRepeat: true }),
    hero({ format: "blind", bans: 3, roleLimit: true }),
    hero({ format: "anti", bans: 6, freshBans: true }),
    hero({ format: "anti", bans: 5 })
  ])("heroes: $format x$bans", (rules) => {
    expect(readHeroRules(asRow(heroCore(rules), [1, 2]), [1, 2])).toEqual(rules);
  });

  it.each([
    hero({ firstMap: { heroes: [2, 1], from: null } }),
    hero({ bans: 2, roleLimit: true, noRepeat: true, firstMap: { heroes: [1], from: 3 } }),
    hero({ format: "protect", firstMap: { heroes: [1], from: 5 } }),
    hero({ format: "blind", bans: 2, firstMap: { heroes: [1], from: null } }),
    hero({ format: "anti", bans: 5, freshBans: true, firstMap: { heroes: [1], from: null } }),
    hero({ format: "anti", bans: 5, firstMap: { heroes: [1], from: 3 } })
  ])("heroes: $format with a first map of its own, from Bo$firstMap.from", (rules) => {
    const core = heroCore(rules);
    expect(readHeroRules(asRow(core, [1, 2]), [1, 2])).toEqual(rules);
    // Map 1 has no turn left in it, wherever the rule reaches.
    expect(core.ruleset.phases[0]).toMatchObject({ steps: [], playable: rules.firstMap?.heroes });
  });

  it("no pick-ban is a row with no phase", () => {
    expect(mapCore(map({ format: "none" })).ruleset.phases).toEqual([]);
    expect(readMapRules(asRow(mapCore(map({ format: "none" })))).format).toBe("none");
    expect(readHeroRules(asRow(heroCore(hero({ format: "none" })))).format).toBe("none");
  });

  it("keeps a hero pool that leaves heroes out", () => {
    expect(readHeroRules(asRow(heroCore(hero({})), [1, 2]), [1, 2, 3]).items).toEqual([1, 2]);
  });
});

describe("rules saved by real tournaments", () => {
  const rows = (saved as unknown as (Omit<PickBanConfig, "item_ids"> & { saved_by: string })[]).map(
    (row) => ({
      ...row,
      item_ids: [1, 2, 3, 4]
    })
  );
  const group = (id: number) => ["control", "Push", "escort", "hybrid"][id - 1] ?? null;
  const read = (row: (typeof rows)[number]) =>
    row.kind === "map" ? readMapRules(row, group) : readHeroRules(row, [1, 2, 3, 4]);

  /** What the engine reads of a stored document: only a ban has a term. */
  const withoutIdleTerms = (ruleset: PickBanRuleset): PickBanRuleset => ({
    ...ruleset,
    phases: ruleset.phases.map((phase) => ({
      ...phase,
      steps: phase.steps.map((step) => (step.action === "ban" ? step : { ...step, lifetime: null }))
    }))
  });

  it("lose the term an older editor put on a protect, which the server now refuses", () => {
    const termed = rows.filter(
      (row) => JSON.stringify(withoutIdleTerms(row.ruleset)) !== JSON.stringify(row.ruleset)
    );
    expect(termed.length).toBeGreaterThan(0);
    for (const row of termed) {
      const written =
        row.kind === "map"
          ? mapCore(readMapRules(row))
          : heroCore(readHeroRules(row, [1, 2, 3, 4]));
      const steps = written.ruleset.phases.flatMap((phase) => phase.steps);
      expect(steps.filter((step) => step.action === "protect" && step.lifetime != null)).toEqual(
        []
      );
    }
  });

  it("read as the formats they were meant to be", () => {
    const formats = rows.map((row) => [row.kind, row.mode, read(row).format].join(" "));
    // The bracket template that also filters by earlier bans, and the six-turn order of one tournament.
    expect(formats.filter((format) => format.endsWith("own"))).toEqual([
      "hero pool own",
      "map pool own"
    ]);
    expect(new Set(formats)).toEqual(
      new Set([
        "hero pool own",
        "hero pool anti",
        "hero pool turns",
        "hero pool protect",
        "map pool own",
        "map pool list",
        "map slots rounds",
        "map progressive loser"
      ])
    );
  });

  it("mean the same when written back", () => {
    for (const row of rows) {
      const rules = read(row);
      const core = row.kind === "map" ? mapCore(rules as MapRules) : heroCore(rules as HeroRules);
      if (rules.format === "own") expect(core.ruleset).toEqual(withoutIdleTerms(row.ruleset));
      // A mode filter turned into a smaller pool is the one rewrite: same maps, no filter.
      else if (rules.items?.length !== 2)
        expect(rulesSignature(core, row.kind)).toBe(
          rulesSignature(
            { mode: row.mode, rotation: row.first_ban_rotation, ruleset: row.ruleset },
            row.kind
          )
        );
    }
  });

  it("turn a filter by mode into the maps of those modes", () => {
    const filtered = rows.find((row) => JSON.stringify(row.ruleset).includes('"item_group"'))!;
    expect(readMapRules(filtered, group)).toMatchObject({
      format: "loser",
      start: "pick",
      newMode: true,
      items: [1, 2]
    });
  });
});

describe("the heroes of a map", () => {
  const limited = (heroes: number[]) => heroCore(hero({ firstMap: { heroes, from: null } }));

  it("tell rules apart: a page that saw none would save them away", () => {
    const signatures = [heroCore(hero({})), limited([1]), limited([1, 2])].map((core) =>
      rulesSignature(core, "hero")
    );
    expect(new Set(signatures).size).toBe(3);
    expect(rulesSignature(limited([2, 1]), "hero")).toBe(signatures[2]);
  });

  it("stay in rules no format describes, and in an own order started from a format", () => {
    const [first, ...rest] = limited([1, 2]).ruleset.phases;
    const later = { ...first, when: { type: "map_index", params: { op: "==", value: 2 } } };
    const odd = {
      ...limited([1, 2]),
      ruleset: { ...limited([1, 2]).ruleset, phases: [later, ...rest] }
    };
    const read = readHeroRules(asRow(odd));
    expect(read.format).toBe("own");
    expect(heroCore(read).ruleset).toEqual(odd.ruleset);
    // Another format chosen next takes the first map's heroes along: these are the second's.
    expect(read.firstMap).toBeNull();

    const rules = hero({ firstMap: { heroes: [1, 2], from: 3 } });
    expect(heroCore(ownFromHero(rules)).ruleset).toEqual(heroCore(rules).ruleset);
  });
});

describe("rules no format describes", () => {
  const odd: PickBanRuleset = {
    ...mapCore(map({ format: "list" })).ruleset,
    on_timeout: "wait"
  };

  it("stay as they were stored, clock and rotation settable", () => {
    const rules = readMapRules({
      mode: "pool",
      first_ban_rotation: "alternate",
      ruleset: odd,
      item_ids: [1]
    });
    expect(rules).toMatchObject({ format: "own", items: [1] });
    expect(mapCore(rules)).toEqual({ mode: "pool", rotation: "alternate", ruleset: odd });
    expect(mapCore({ ...rules, timer: 30, opener: "fixed" })).toEqual({
      mode: "pool",
      rotation: "fixed",
      ruleset: { ...odd, timer_seconds: 30 }
    });
  });

  it("start from the format they leave, move by move", () => {
    const veto = ownFromMap(map({ noReturn: true }), [3]);
    const [phase] = mapCore(veto).ruleset.phases;
    expect(phase.generator).toBeNull();
    expect(phase.steps.map((move) => `${move.action} ${move.actors}`)).toEqual([
      "ban first",
      "ban second",
      "decider system"
    ]);
    expect(phase.pool_filter).toEqual(
      mapCore(map({ noReturn: true })).ruleset.phases[0].pool_filter
    );

    // The server's own order for a Bo3 and a Bo5 out of seven maps.
    const list = mapCore(
      ownFromMap(map({ format: "list", items: [1, 2, 3, 4, 5, 6, 7] }), [3, 5, 3])
    );
    expect(
      list.ruleset.phases.map((one) => one.steps.map((move) => move.action).join(" "))
    ).toEqual(["ban ban pick pick decider", "ban ban pick pick pick pick decider"]);

    const turns = hero({ bans: 2, opener: "alternate" });
    expect(heroCore(ownFromHero(turns))).toEqual(heroCore(turns));
  });

  it("start with an order the chosen maps are enough for", () => {
    const moves = (rules: MapRules) =>
      mapCore(rules)
        .ruleset.phases[0].steps.map((move) => move.action)
        .join(" ");
    // Exactly the three maps a Bo3 plays: two bans, as in a longer list, would leave one map for three games.
    expect(moves(ownFromMap(map({ format: "list", items: [1, 2, 3] }), [3]))).toBe(
      "pick pick decider"
    );
    expect(moves(ownFromMap(map({ format: "list" }), [3]))).toBe("ban ban pick pick decider");
    expect(moves(ownFromMap(map({}), [3], 2))).toBe("ban decider");
    expect(moves(ownFromMap(map({}), [3], 4))).toBe("ban ban ban decider");
  });
});

describe("cards", () => {
  const preset = (
    id: string,
    kind: "map" | "hero",
    rules: RulesCore,
    values: Partial<PickBanPreset> = {}
  ) =>
    ({
      id,
      kind,
      modes: [rules.mode],
      ruleset: rules.ruleset,
      first_ban_rotation: null,
      mix_eligible: kind === "hero",
      mix_only: false,
      ...values
    }) satisfies PickBanPreset;
  const draft = heroCore(ownFromHero(hero({ bans: 2 })));
  const special: RulesCore = {
    ...draft,
    ruleset: {
      ...draft.ruleset,
      phases: [{ ...draft.ruleset.phases[0], steps: [...draft.ruleset.phases[0].steps].reverse() }]
    }
  };
  const presets = [
    preset("map_slot_veto", "map", mapCore(map({ timer: 45 }))),
    preset("map_loser", "map", mapCore(map({ format: "loser", newMode: true }))),
    preset("two_bans", "hero", heroCore(hero({ bans: 2, timer: 30 })), {
      first_ban_rotation: "alternate"
    }),
    preset("special", "hero", special, { first_ban_rotation: "result_winner_first" }),
    preset("draft", "hero", special, { mix_only: true })
  ];

  it("offers the formats the game's presets are, its own rules, then own order and none", () => {
    expect(mapFormatCards(presets).map((card) => card.format)).toEqual([
      "rounds",
      "loser",
      "own",
      "none"
    ]);
    expect(heroFormatCards(presets).map((card) => card.preset?.id ?? card.format)).toEqual([
      "turns",
      "special",
      "own",
      "none"
    ]);
  });

  it("opens a card on the game's own settings", () => {
    const [rounds, loser] = mapFormatCards(presets);
    expect(startMapRules(rounds, presets, [])).toMatchObject({ format: "rounds", timer: 45 });
    expect(startMapRules(loser, presets, [7, 8])).toMatchObject({ newMode: true, items: [7, 8] });
    const [turns] = heroFormatCards(presets);
    expect(startHeroRules(turns, presets, 5)).toMatchObject({
      bans: 2,
      timer: 30,
      opener: "alternate"
    });
    expect(startHeroRules({ format: "anti", preset: null }, presets, 6)).toMatchObject({
      bans: 6,
      freshBans: true
    });
  });

  it("keeps a preset's card lit while only its clock or rotation change", () => {
    const cards = heroFormatCards(presets);
    const rules = startHeroRules(cards[1], presets, 5);
    expect(chosenCard(cards, rules, "hero")?.preset?.id).toBe("special");
    const slower = { ...rules, timer: 120, opener: "fixed" as const };
    expect(chosenCard(cards, slower, "hero")?.preset?.id).toBe("special");
    const edited = ownFromHero(hero({ bans: 3 }));
    expect(chosenCard(cards, edited, "hero")).toEqual({ format: "own", preset: null });
  });
});
