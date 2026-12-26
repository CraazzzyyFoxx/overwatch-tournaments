// @vitest-environment happy-dom
//
// «Maps and bans» as an organizer uses it: the page opens whatever is saved, the draft lives until it is saved as one
// document, and the server's verdict decides what the readiness line says. How a format becomes a ruleset and back is
// `lib/tournament/pre-game-rules.test.ts`; how scopes, cells and copies work is `pre-game-plan.test.ts`.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { ApiError } from "@/lib/api/error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { heroCore, mapCore, type HeroRules, type MapRules, type RulesCore } from "@/lib/tournament/pre-game-rules";
import { catalogEntity, catalogMap, catalogMode } from "@/test/catalog";
import type {
  PickBanConfig,
  PickBanConfigUpsertInput,
  PickBanPreset,
  PickBanProblem,
  PickBanRulesDocument,
  Stage
} from "@/types/tournament.types";

import PreGameSettingsPage from "./page";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getRules = vi.fn();
const saveRules = vi.fn();
const previewRules = vi.fn();
const getRulesCatalog = vi.fn();
const getStages = vi.fn();
const getStagePlannedRounds = vi.fn();
const getEncounters = vi.fn();

vi.mock("@/services/admin.service", () => ({
  default: {
    getTournament: () => Promise.resolve({ id: 84, workspace_id: 3, discipline: "overwatch", roster_shape: null }),
    getStages: (...args: unknown[]) => getStages(...args),
    getStagePlannedRounds: (...args: unknown[]) => getStagePlannedRounds(...args)
  }
}));
vi.mock("@/services/encounter.service", () => ({
  default: { getAll: (...args: unknown[]) => getEncounters(...args) }
}));
vi.mock("@/services/pickBan.service", () => ({
  default: {
    getRules: (...args: unknown[]) => getRules(...args),
    saveRules: (...args: unknown[]) => saveRules(...args),
    previewRules: (...args: unknown[]) => previewRules(...args),
    getRulesCatalog: (...args: unknown[]) => getRulesCatalog(...args),
    validateRuleset: () => Promise.resolve({ valid: true, issues: [] })
  }
}));
vi.mock("@/services/catalog.service", () => ({
  default: {
    list: (_discipline: string, kind: string) => Promise.resolve({ results: kind === "map" ? MAPS : HEROES })
  }
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() } }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ isLoaded: true, canAccessPermission: () => true })
}));
vi.mock("use-debounce", () => ({ useDebounce: <Value,>(value: Value) => [value] }));

// The selected rules and round live in the URL, written with the History API.
let rerender: (() => void) | null = null;
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "84" }),
  usePathname: () => "/admin/tournaments/84/settings/pre-game",
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() })
}));

const CONTROL = catalogMode(50, "Control");
const HYBRID = catalogMode(51, "Hybrid");
const MAPS = [
  catalogMap(1, CONTROL, { name: "Busan" }),
  catalogMap(2, CONTROL, { name: "Ilios" }),
  catalogMap(3, CONTROL, { name: "Nepal" }),
  catalogMap(4, HYBRID, { name: "Hollywood" }),
  catalogMap(5, HYBRID, { name: "King's Row" }),
  catalogMap(6, HYBRID, { name: "Midtown" }),
  // A brawl-only map is never part of a ranked series.
  catalogMap(99, catalogMode(52, "Elimination"), { name: "Junkenstein", attrs: { in_competitive: false } })
];
const HEROES = ["tank", "damage", "support"].map((role, index) =>
  catalogEntity({ id: 101 + index, name: `Hero ${role}`, slug: role, attrs: { class: role } })
);

const stage = (id: number, name: string, order: number) =>
  ({
    id,
    name,
    order,
    tournament_id: 84,
    stage_type: "single_elimination",
    max_rounds: 2,
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    items: []
  }) as unknown as Stage;
const PLAYOFFS = stage(10, "Playoffs", 1);
const BRACKET = [
  { stage_id: 10, round: 1, best_of: 3 },
  { stage_id: 10, round: 2, best_of: 5 }
];

const MAP_RULES: MapRules = {
  format: "rounds",
  opener: "result_loser_first",
  timer: 60,
  noReturn: false,
  start: "pick",
  newMode: false,
  items: [],
  own: null
};
const HERO_RULES: HeroRules = {
  format: "turns",
  opener: "alternate",
  timer: 60,
  bans: 1,
  roleLimit: false,
  noRepeat: true,
  freshBans: false,
  firstMap: null,
  items: null,
  own: null
};

const row = (kind: "map" | "hero", core: RulesCore, rest: Partial<PickBanConfig> = {}): PickBanConfig => ({
  id: 1,
  tournament_id: 84,
  kind,
  stage_id: null,
  round: null,
  third_place: false,
  stage_type: rest.round == null ? null : "single_elimination",
  mode: core.mode,
  first_pick_rule: "higher_seed",
  first_ban_rotation: core.rotation,
  ruleset: core.ruleset,
  item_ids: [],
  slots: [],
  ...rest
});
const cells = (...groups: number[][]) =>
  groups.map((candidates, index) => ({ position: index + 1, reserve_item_id: null, candidates }));

const byRounds = mapCore(MAP_RULES);
const SAVED = [
  row("map", byRounds, { id: 1 }),
  row("map", byRounds, { id: 2, stage_id: 10, round: 1, slots: cells([1, 2, 3], [4, 5, 6], [1, 2]) }),
  row("map", byRounds, { id: 3, stage_id: 10, round: 2, slots: cells([1, 2], [4, 5], [2, 3], [5, 6], [1, 3]) }),
  row("hero", heroCore(HERO_RULES), { id: 4, item_ids: HEROES.map((hero) => hero.id) })
];

const preset = (id: string, kind: "map" | "hero", core: RulesCore): PickBanPreset => ({
  id,
  kind,
  modes: [core.mode],
  ruleset: core.ruleset,
  first_ban_rotation: core.rotation,
  mix_eligible: false,
  mix_only: false
});
const CATALOG = {
  leaves: [],
  constraints: [],
  groups: { map: [], hero: [] },
  presets: [
    preset("map_slot_veto", "map", byRounds),
    preset("map_loser_picks", "map", mapCore({ ...MAP_RULES, format: "loser" })),
    preset("hero_turns", "hero", heroCore({ ...HERO_RULES, noRepeat: false }))
  ]
};

const document_ = (configs: PickBanConfig[], rest: Partial<PickBanRulesDocument> = {}): PickBanRulesDocument => ({
  configs,
  revision: "r1",
  sources: [],
  ...rest
});

let container: HTMLDivElement;
let root: Root;
let queries: QueryClient;

async function settle(times = 8) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

function Harness() {
  const [, force] = useState(0);
  useEffect(() => {
    rerender = () => force((value) => value + 1);
  }, []);
  return <PreGameSettingsPage />;
}

async function open(rules: PickBanRulesDocument, { url = "" }: { url?: string } = {}) {
  getRules.mockResolvedValue(rules);
  window.history.replaceState(null, "", `/admin/tournaments/84/settings/pre-game${url}`);
  const write = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, "replaceState").mockImplementation((...args) => {
    write(...args);
    rerender?.();
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider client={queries}>
          <Harness />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  await settle();
}

const named = (selector: string, name: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (element) => element.getAttribute("aria-label") === name || element.textContent?.trim().startsWith(name)
  );
function control(name: string, selector = "button"): HTMLElement {
  const found = named(selector, name);
  if (found == null) throw new Error(`no control named "${name}"`);
  return found;
}
const card = (group: string, title: string) => {
  const found = [...control(group, '[role="radiogroup"]').querySelectorAll<HTMLElement>('[role="radio"]')].find((one) =>
    one.textContent?.startsWith(title)
  );
  if (found == null) throw new Error(`no format "${title}" under "${group}"`);
  return found;
};
async function press(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    element.click();
  });
  await settle(4);
}
const text = () => document.body.textContent ?? "";

const MAPS_GROUP = "How maps are picked";
const HEROES_GROUP = "How heroes are banned";

async function saved(): Promise<{ configs: PickBanConfigUpsertInput[]; revision: string }> {
  await press(control("Save changes"));
  expect(saveRules).toHaveBeenCalledTimes(1);
  expect(saveRules.mock.calls[0][0]).toBe(84);
  return saveRules.mock.calls[0][1];
}
const rowsOf = (configs: PickBanConfigUpsertInput[], kind: "map" | "hero") => configs.filter((one) => one.kind === kind);

beforeEach(() => {
  getStages.mockResolvedValue([PLAYOFFS]);
  getStagePlannedRounds.mockResolvedValue([]);
  getEncounters.mockResolvedValue({ results: BRACKET });
  getRulesCatalog.mockResolvedValue(CATALOG);
  previewRules.mockResolvedValue({ problems: [], trial: null });
  saveRules.mockImplementation((_id: number, input: { configs: PickBanConfigUpsertInput[] }) =>
    Promise.resolve(document_(input.configs as unknown as PickBanConfig[], { revision: "r2" }))
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  for (const mock of [getRules, saveRules, previewRules, getRulesCatalog, getStages, getStagePlannedRounds, getEncounters]) {
    mock.mockReset();
  }
  rerender = null;
});

describe("Maps and bans", () => {
  it("opens saved rules as formats with their maps, with nothing to save", async () => {
    await open(document_(SAVED));

    expect(card(MAPS_GROUP, "Maps by round").getAttribute("aria-checked")).toBe("true");
    expect(card(HEROES_GROUP, "Taking turns").getAttribute("aria-checked")).toBe("true");
    const table = document.getElementById("rounds");
    expect(table?.textContent).toContain("King's Row");
    expect(table?.textContent).not.toContain("Choose maps");
    expect(text()).toContain("All set: rooms will open in all 2 rounds.");
    expect(named("button", "Save changes")).toBeUndefined();
  });

  it("saves a changed format as one document, checked against the revision it was read with", async () => {
    await open(document_(SAVED));
    await press(card(MAPS_GROUP, "Loser picks"));

    const { configs, revision } = await saved();
    expect(revision).toBe("r1");
    // The rounds' own maps went with the format that needed them; the maps out of rotation were never offered.
    expect(rowsOf(configs, "map")).toHaveLength(1);
    expect(rowsOf(configs, "map")[0]).toMatchObject({ stage_id: null, mode: "progressive", item_ids: [1, 2, 3, 4, 5, 6] });
    expect(rowsOf(configs, "hero")).toHaveLength(1);
    expect(named("button", "Save changes")).toBeUndefined();
  });

  it("brings a format's own settings and maps back when it is chosen again", async () => {
    await open(document_(SAVED));
    await press(card(MAPS_GROUP, "Loser picks"));
    await press(card(MAPS_GROUP, "Maps by round"));

    expect(document.getElementById("rounds")?.textContent).toContain("King's Row");
    expect(named("button", "Save changes")).toBeUndefined();
  });

  it("starts from nothing: choose a format, let the page fill the table, save maps for every round", async () => {
    await open(document_([]));
    expect(text()).toContain("Choose how teams pick maps and ban heroes");
    expect(previewRules).not.toHaveBeenCalled();

    await press(card(MAPS_GROUP, "Maps by round"));
    expect(document.getElementById("rounds")?.textContent).toContain("Choose maps");
    await press(control("Fill in automatically"));

    const { configs } = await saved();
    const rounds = rowsOf(configs, "map").filter((one) => one.round != null);
    expect(rounds.map((one) => [one.round, one.slots?.length])).toEqual([
      [1, 3],
      [2, 5]
    ]);
    expect(rounds.every((one) => one.slots?.every((slot) => slot.candidates.length >= 2))).toBe(true);
  });

  it("starts an own order from real turns even when nothing was chosen before", async () => {
    await open(document_([]));
    await press(card(MAPS_GROUP, "Your own order"));
    await press(card(HEROES_GROUP, "Your own order"));

    const { configs } = await saved();
    for (const kind of ["map", "hero"] as const) {
      expect(rowsOf(configs, kind)[0].ruleset.phases[0].steps.length).toBeGreaterThan(1);
    }
  });

  it("opens the own order of a saved format, though it writes the same rules", async () => {
    await open(document_(SAVED));
    await press(card(HEROES_GROUP, "Your own order"));
    expect(card(HEROES_GROUP, "Your own order").getAttribute("aria-checked")).toBe("true");
    expect(named("button", "Save changes")).toBeUndefined();
  });

  it("plays the first map of the longer matches with chosen heroes, and names the rounds that reaches", async () => {
    await open(document_(SAVED));
    await press(control("Limit heroes"));
    const tank = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button[aria-pressed]')].find((one) =>
      one.textContent?.includes("Hero tank")
    );
    if (tank == null) throw new Error("no tank to choose");
    await press(tank);
    await press(control("Choose 1"));
    expect(text()).toContain("Only the chosen heroes are played: 1 of 3.");
    expect(text()).toContain("Playoffs: all rounds.");

    await press(control("In all of them"));
    await press(control("From Bo5", '[role="option"]'));
    expect(text()).toContain("Playoffs: Final.");

    const { configs } = await saved();
    const [first, ...rest] = rowsOf(configs, "hero")[0].ruleset.phases;
    expect(first).toMatchObject({ steps: [], playable: [101] });
    expect(JSON.stringify(first.when)).toContain('{"type":"best_of","params":{"op":">=","value":5}}');
    expect(rest).toEqual(heroCore(HERO_RULES).ruleset.phases);
  });

  it("changes one map of one round by hand", async () => {
    await open(document_(SAVED));
    const cell = [...(document.getElementById("round-10:1")?.querySelectorAll<HTMLElement>("[aria-expanded]") ?? [])][2];
    await press(cell);
    const nepal = [...document.querySelectorAll<HTMLElement>('[aria-label$=", map 3"] button[aria-pressed]')].find(
      (one) => one.textContent?.includes("Nepal")
    );
    if (nepal == null) throw new Error("no Nepal in the editor");
    await press(nepal);

    const { configs } = await saved();
    const round = rowsOf(configs, "map").find((one) => one.round === 1);
    expect(round?.slots?.map((slot) => slot.candidates)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
      [1, 2, 3]
    ]);
  });

  it("keeps an exception's rules apart, and gives them up for the common ones", async () => {
    const final = row("hero", heroCore({ ...HERO_RULES, bans: 2 }), {
      id: 5,
      stage_id: 10,
      round: 2,
      item_ids: HEROES.map((hero) => hero.id)
    });
    await open(document_([...SAVED, final]), { url: "?scope=10:2" });
    // Its map rules are the tournament's; only the hero bans are its own.
    expect(document.getElementById("maps")?.textContent).toContain("Same as everyone else");
    await press(control("Back to the common ones"));

    const { configs } = await saved();
    expect(rowsOf(configs, "hero")).toHaveLength(1);
    expect(rowsOf(configs, "hero")[0].stage_id).toBeNull();
    expect(rowsOf(configs, "map")).toHaveLength(3);
  });

  it("lists no exception for a round the bracket does not have, and still keeps it", async () => {
    const gone = row("map", mapCore({ ...MAP_RULES, timer: 180 }), {
      id: 7,
      stage_id: 10,
      round: 9,
      slots: cells([1, 2])
    });
    await open(document_([...SAVED, gone]));
    expect(text()).toContain("the whole tournament");
    await press(card(HEROES_GROUP, "No bans"));

    const { configs } = await saved();
    expect(rowsOf(configs, "map").find((one) => one.round === 9)?.ruleset.timer_seconds).toBe(180);
  });

  it("names the rounds whose room would not open and takes the organizer there", async () => {
    const missing = (map: number): PickBanProblem => ({
      code: "maps_missing",
      kind: "map",
      stage_id: 10,
      round: 2,
      third_place: false,
      map,
      have: 0
    });
    previewRules.mockResolvedValue({ problems: [missing(1), missing(2)], trial: null });
    await open(document_(SAVED));

    expect(text()).toContain("Not enough maps: Final.");
    expect(text()).not.toContain("All set");
    await press(control("Show"));
    expect(new URLSearchParams(window.location.search).get("round")).toBe("10:2");
  });

  it("asks for a look at the rounds of a stage that changed its format, until they are saved", async () => {
    getEncounters.mockResolvedValue({ results: [] });
    getStagePlannedRounds.mockResolvedValue([1, 2]);
    await open(document_(SAVED));
    expect(text()).toContain("All set");

    // Only the stages are read again: the rounds must follow their format on their own.
    getStages.mockResolvedValue([{ ...PLAYOFFS, stage_type: "double_elimination" }]);
    getStagePlannedRounds.mockResolvedValue([-2, -1, 1, 2, 3]);
    await act(async () => queries.invalidateQueries({ queryKey: adminQueryKeys.stages(84) }));
    await settle();
    expect(document.getElementById("round-10:-2")).not.toBeNull();
    expect(text()).toMatch(/The stage format changed\. Check the maps and bans: [^,]+, [^,]+\. Keep as is/);
    expect(text()).not.toContain("All set");

    // A save of anything else looks them over too: one button is enough.
    await press(card(HEROES_GROUP, "No bans"));
    expect(named("button", "Keep as is")).toBeUndefined();
    await press(control("Discard"));

    // Somebody else saved meanwhile: with nothing to discard here, the page reads their rules by itself.
    saveRules.mockRejectedValueOnce(new ApiError(409, [{ msg: "changed", code: "pick_ban_rules_changed" }]));
    getRules.mockResolvedValue(document_(SAVED, { revision: "r7" }));
    await press(control("Keep as is"));
    expect(notify.error).toHaveBeenLastCalledWith("The rules have just changed. Check them once more.");
    await settle();
    await press(control("Keep as is"));
    expect(saveRules.mock.calls.map(([, input]) => input.revision)).toEqual(["r1", "r7"]);
    expect(text()).toContain("All set");
  });

  it("leaves every saved rule where it was when its round is fine as it is", async () => {
    // Both rounds play the same list of their own: an edit reads it as the tournament's and drops the tournament's one.
    const list = mapCore({ ...MAP_RULES, format: "list" });
    const own = (id: number, round: number) =>
      row("map", list, { id, stage_id: 10, round, stage_type: "double_elimination", item_ids: [1, 2, 3, 4, 5] });
    const rows = [row("map", list, { id: 1, item_ids: [1, 2, 3, 4, 5, 6] }), own(2, 1), own(3, 2), SAVED[3]];
    await open(document_(rows));
    await press(control("Keep as is"));

    expect(saveRules).toHaveBeenCalledExactlyOnceWith(84, {
      revision: "r1",
      configs: rows.map(({ id: _id, tournament_id: _tournament, stage_type: _format, ...rest }) => rest)
    });
  });

  it.each([
    { wins: null, rounds: 3 },
    { wins: 3, rounds: 5 }
  ])("lists $rounds rounds of a Swiss of four that ends a team's run at $wins wins", async ({ wins, rounds }) => {
    const items = [{ inputs: [1, 2, 3, 4].map((team_id) => ({ team_id })) }];
    getStages.mockResolvedValue([{ ...PLAYOFFS, stage_type: "swiss", max_rounds: 5, swiss_qualify_wins: wins, items }]);
    getEncounters.mockResolvedValue({ results: [] });
    await open(document_([SAVED[0]]));
    expect(document.querySelectorAll('[id^="round-10:"]')).toHaveLength(rounds);
  });

  it.each([
    { what: "the longer run of a group added since", groups: [4, 6], rounds: 5 },
    { what: "nothing for teams a group got since", groups: [6], rounds: 3 }
  ])("adds $what to the generated rounds of a round robin", async ({ groups, rounds }) => {
    const items = groups.map((teams, index) => ({
      id: index + 1,
      inputs: Array.from({ length: teams }, (_, team) => ({ team_id: team + 1 }))
    }));
    getStages.mockResolvedValue([{ ...PLAYOFFS, stage_type: "round_robin", items }]);
    getEncounters.mockResolvedValue({
      results: [1, 2, 3].map((round) => ({ stage_id: 10, stage_item_id: 1, round, best_of: 3 }))
    });
    await open(document_([SAVED[0]]));
    expect(document.querySelectorAll('[id^="round-10:"]')).toHaveLength(rounds);
  });

  it("keeps the edits and says why when somebody else saved first", async () => {
    saveRules.mockRejectedValue(new ApiError(409, [{ msg: "changed", code: "pick_ban_rules_changed" }]));
    await open(document_(SAVED));
    await press(card(HEROES_GROUP, "No bans"));
    const theirs = row("hero", heroCore({ ...HERO_RULES, format: "blind" }), { id: 4, item_ids: [101, 102, 103] });
    getRules.mockResolvedValue(document_([...SAVED.slice(0, 3), theirs], { revision: "r7" }));
    await press(control("Save changes"));

    expect(text()).toContain("someone else saved them, or a stage was deleted");
    expect(card(HEROES_GROUP, "No bans").getAttribute("aria-checked")).toBe("true");
    // The message promises the current rules after a discard.
    await press(control("Discard"));
    expect(card(HEROES_GROUP, "Taking turns").getAttribute("aria-checked")).toBe("false");
    expect(card(HEROES_GROUP, "No bans").getAttribute("aria-checked")).toBe("false");
  });

  it("says beside the save button why the server refused", async () => {
    saveRules.mockRejectedValue(new ApiError(422, [{ msg: "Too many bans", code: "pick_ban_ruleset_invalid" }]));
    await open(document_(SAVED));
    await press(card(HEROES_GROUP, "No bans"));
    await press(control("Save changes"));

    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Too many bans");
  });

  it("takes no edits while a save is on its way: they would be lost under its answer", async () => {
    const answer = Promise.withResolvers<PickBanRulesDocument>();
    saveRules.mockReturnValueOnce(answer.promise);
    await open(document_(SAVED));
    await press(card(HEROES_GROUP, "No bans"));
    await press(control("Save changes"));
    expect(document.getElementById("maps")?.closest("[inert]")).not.toBeNull();

    answer.resolve(document_(saveRules.mock.calls[0][1].configs, { revision: "r2" }));
    await settle();
    expect(document.getElementById("maps")?.closest("[inert]")).toBeNull();
    expect(card(HEROES_GROUP, "No bans").getAttribute("aria-checked")).toBe("true");
    expect(named("button", "Save changes")).toBeUndefined();
  });

  it("follows the server again once an edit is undone by hand", async () => {
    await open(document_(SAVED));
    await press(card(HEROES_GROUP, "No bans"));
    await press(card(HEROES_GROUP, "Taking turns"));
    expect(named("button", "Save changes")).toBeUndefined();

    const closed = row("hero", heroCore({ ...HERO_RULES, format: "none" }), { id: 4 });
    getRules.mockResolvedValue(document_([...SAVED.slice(0, 3), closed], { revision: "r9" }));
    await act(async () => queries.invalidateQueries());
    await settle();
    expect(card(HEROES_GROUP, "No bans").getAttribute("aria-checked")).toBe("true");
  });

  it("follows the server again once a map chosen in an empty cell is taken back", async () => {
    await open(document_([SAVED[0], SAVED[2], SAVED[3]]));
    await press(document.getElementById("round-10:1")!.querySelectorAll<HTMLElement>("[aria-expanded]")[0]);
    for (const pressed of ["false", "true"]) {
      const busan = [...document.querySelectorAll<HTMLElement>(`[aria-label$=", map 1"] button[aria-pressed="${pressed}"]`)].find(
        (one) => one.textContent?.includes("Busan")
      );
      if (busan == null) throw new Error("no Busan in the editor");
      await press(busan);
    }
    expect(named("button", "Save changes")).toBeUndefined();

    getRules.mockResolvedValue(document_(SAVED, { revision: "r9" }));
    await act(async () => queries.invalidateQueries());
    await settle();
    expect(document.getElementById("round-10:1")?.textContent).toContain("Hollywood");
  });

  it("starts an own order for every series length its rules reach", async () => {
    // The final has bans of its own, and still plays the common map rules.
    const list = row("map", mapCore({ ...MAP_RULES, format: "list" }), { id: 1, item_ids: [1, 2, 3, 4, 5, 6] });
    const final = row("hero", heroCore({ ...HERO_RULES, bans: 2 }), { id: 5, stage_id: 10, round: 2, item_ids: [101, 102, 103] });
    await open(document_([list, SAVED[3], final]));
    await press(card(MAPS_GROUP, "Your own order"));

    const { configs } = await saved();
    expect(rowsOf(configs, "map")[0].ruleset.phases.map((one) => one.when)).toEqual(
      [3, 5].map((value) => ({ type: "best_of", params: { op: "==", value } }))
    );
  });

  it("forgets a format's settings with the draft they were made in", async () => {
    const noRepeat = () => {
      const found = document.getElementById("bans")?.querySelector<HTMLElement>('[role="switch"]');
      if (found == null) throw new Error("no switch among the ban rules");
      return found;
    };
    await open(document_([]));
    await press(card(HEROES_GROUP, "Taking turns"));
    const before = noRepeat().getAttribute("aria-checked");
    await press(noRepeat());
    await press(card(HEROES_GROUP, "No bans"));
    await press(control("Discard"));
    await press(card(HEROES_GROUP, "Taking turns"));

    expect(noRepeat().getAttribute("aria-checked")).toBe(before);
  });

  it("keeps the draft on screen while a stage added meanwhile loads its rounds", async () => {
    await open(document_(SAVED));
    await press(card(HEROES_GROUP, "No bans"));
    const planned = Promise.withResolvers<number[]>();
    getStagePlannedRounds.mockReturnValue(planned.promise);
    getStages.mockResolvedValue([PLAYOFFS, stage(11, "Finals", 2)]);
    await act(async () => queries.invalidateQueries());
    await settle();

    expect(card(HEROES_GROUP, "No bans").getAttribute("aria-checked")).toBe("true");
    planned.resolve([1]);
    await settle();
    expect(document.getElementById("round-11:1")).not.toBeNull();
    expect(card(HEROES_GROUP, "No bans").getAttribute("aria-checked")).toBe("true");
  });

  it("does not save an exception whose list is empty: the common rules would play instead", async () => {
    const common = row("map", mapCore({ ...MAP_RULES, format: "list" }), { id: 1, item_ids: [1, 2, 3, 4, 5, 6] });
    const own = mapCore({ ...MAP_RULES, format: "loser" });
    const final = row("map", own, { id: 6, stage_id: 10, round: 2, item_ids: [1, 2] });
    await open(document_([common, final]), { url: "?scope=10:2" });
    const pool = document.getElementById("pool");
    for (const name of ["Busan", "Ilios"]) {
      const chosen = [...(pool?.querySelectorAll<HTMLElement>('button[aria-pressed="true"]') ?? [])].find((one) =>
        one.textContent?.includes(name)
      );
      if (chosen == null) throw new Error(`${name} is not in the list`);
      await press(chosen);
    }
    expect(text()).toContain("The list has fewer maps than the match needs: Final.");
    await press(control("Save changes"));

    expect(saveRules).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("The map list is empty: Final.");
  });

  it("takes a past tournament's rules and maps as an unsaved edit, round for round", async () => {
    // It has maps for its final only: they are the final's here too, not the first round's.
    const past = [SAVED[0], SAVED[2], SAVED[3]].map((one) => ({
      ...one,
      tournament_id: 70,
      stage_id: one.stage_id == null ? null : 7
    }));
    getStages.mockImplementation((id: number) => Promise.resolve([id === 70 ? stage(7, "Bracket", 1) : PLAYOFFS]));
    getEncounters.mockImplementation((_page: number, _query: string, id: number) =>
      Promise.resolve({ results: id === 70 ? BRACKET.map((one) => ({ ...one, stage_id: 7 })) : BRACKET })
    );
    await open(document_([], { sources: [{ tournament_id: 70, name: "Winter Cup", start_date: null }] }));
    getRules.mockResolvedValue(document_(past));
    await press(control("Take from a past tournament"));
    await press(control("Winter Cup", '[role="option"]'));

    expect(document.getElementById("round-10:2")?.textContent).toContain("King's Row");
    expect(document.getElementById("round-10:1")?.textContent).not.toContain("King's Row");
    const { configs } = await saved();
    expect(rowsOf(configs, "map").map((one) => [one.stage_id, one.round, one.slots?.length])).toEqual(
      expect.arrayContaining([[10, 2, 5]])
    );
    expect(rowsOf(configs, "map").some((one) => one.round === 1)).toBe(false);
  });
});
