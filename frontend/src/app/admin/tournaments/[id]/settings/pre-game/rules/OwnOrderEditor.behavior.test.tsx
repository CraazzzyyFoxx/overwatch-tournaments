// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import ownOrders from "@/test/own-orders.json";
import type {
  MapVetoMode,
  PickBanKind,
  PickBanRuleset,
  PickBanRulesIssue
} from "@/types/tournament.types";
import type { CatalogueItem } from "../ItemToggles";
import { OwnOrderEditor } from "./OwnOrderEditor";

/** The games' ready orders and the distinct ones tournaments have saved. */
const orders = ownOrders as unknown as Record<
  string,
  [string, PickBanKind, MapVetoMode, PickBanRuleset]
>;

// Each game's ready rules are its own orders: they say whether the game drafts characters.
vi.mock("./useRulesCatalog", () => ({
  useRulesCatalog: (discipline: string) => ({
    data: {
      leaves: [],
      constraints: [],
      groups: { hero: [], map: [] },
      presets: Object.entries(orders)
        .filter(([, [game]]) => game === discipline)
        .map(([id, [, kind, , ruleset]]) => ({ id, kind, ruleset }))
    }
  })
}));
declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mount(
  name: string,
  issues: PickBanRulesIssue[] = [],
  [discipline, kind, mode, initial] = orders[name],
  catalogue: CatalogueItem[] = []
) {
  const changes = vi.fn<(next: PickBanRuleset) => void>();
  const root = document.createElement("div");
  document.body.appendChild(root);
  function Editor() {
    const [ruleset, set] = useState(initial);
    return (
      <OwnOrderEditor
        discipline={discipline}
        kind={kind}
        mode={mode}
        ruleset={ruleset}
        catalogue={catalogue}
        issues={issues}
        onChange={(next) => {
          changes(next);
          set(next);
        }}
      />
    );
  }
  await act(async () => createRoot(root).render(<Editor />));
  return { root, changes, initial, current: () => changes.mock.lastCall?.[0] ?? initial };
}

const button = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
const moveCards = (scope: ParentNode) => [
  ...scope.querySelectorAll<HTMLElement>('button[id*="-move-"]')
];
async function click(node: Element | undefined | null) {
  if (!node) throw Error("Missing control");
  await act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function menuAction(root: ParentNode, label: string, action: string) {
  await click(root.querySelector(`[aria-label="${label}"]`));
  await click(
    [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === action)
  );
}

async function choose(field: string, option: string) {
  const label = [...document.querySelectorAll("label")].find((node) => node.textContent === field);
  const trigger = document.getElementById(label!.htmlFor)!;
  await act(async () =>
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
  );
  const item = [...document.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent === option
  );
  await click(item);
}

describe("reading existing orders", () => {
  it.each(Object.keys(orders))("opens %s without rewriting any saved value", async (name) => {
    const documentBefore = structuredClone(orders[name][3]);
    const { root, changes, initial } = await mount(name);
    const lanes = root.querySelectorAll("section");
    expect(lanes).toHaveLength(initial.phases.length);
    for (const [index, lane] of initial.phases.entries()) {
      const moves = moveCards(lanes[index]);
      expect(moves).toHaveLength(lane.steps.length);
      if (moves.length) {
        const member = lane.steps.findIndex(
          (step) => step.action === "assign" || step.member != null
        );
        await click(moves[Math.max(0, member)]);
        expect(lanes[index].textContent).toContain("Who");
        if (member >= 0) {
          expect(lanes[index].textContent).toContain("only run in a pickup mix");
          expect(lanes[index].querySelector('[role="combobox"]')?.hasAttribute("disabled")).toBe(
            true
          );
        }
      } else
        expect(lanes[index].textContent).toContain(
          lane.generator === "bracket" ? "series length" : "until one remains"
        );
    }
    expect(initial).toEqual(documentBefore);
    expect(changes).not.toHaveBeenCalled();
  });
});

it("adds, edits, moves between orders, splits, merges and removes moves", async () => {
  const { current, root, initial } = await mount("saved_16");
  await click(button("Move", root));
  expect(current().phases[0].steps.at(-1)).toMatchObject({ actors: "first", action: "ban" });
  await choose("Who", "Both teams");
  await choose("What", "Protect");
  const added = current().phases[0].steps.at(-1)!;
  expect(added).toMatchObject({ actors: "both", action: "protect" });
  await click(button("Move left", root));
  expect(current().phases[0].steps[1]).toEqual(added);
  await click(button("Different order from map 2", root));
  const [first, second] = current().phases;
  expect(second.steps.map((step) => step.action)).toEqual(["ban", "protect", "ban"]);
  expect(second.steps[1].id).not.toBe(added.id);
  await click(button("Move right", root));
  await click(button("Move right", root));
  expect(current().phases[1].steps[0]).toEqual(added);
  expect(current().phases[0].steps).toEqual(initial.phases[0].steps);
  await click(button("Remove move", root));
  expect(current().phases[1]).toEqual(second);
  await click(button("Same order on every map", root));
  expect(current()).toEqual(initial);
  expect(first.when).toEqual({ type: "map_index", params: { op: "==", value: 1 } });
});

it("inserts a specific order before the catch-all and keeps its identity while duplicating and reordering", async () => {
  const { current, root, initial } = await mount("saved_16");
  await menuAction(root, "Move order menu", "Add an order for other maps");
  const extra = current().phases[0];
  expect(extra.when).toEqual({ type: "is_last_map", params: {} });
  expect(current().phases[1]).toEqual(initial.phases[0]);
  await menuAction(root, "Settings: Last map", "Move down");
  expect(current().phases.at(-1)).toEqual(extra);
  await menuAction(root, "Settings: Every map", "Duplicate order");
  const copy = current().phases[1];
  expect(copy.steps[0].eligible).toEqual(initial.phases[0].steps[0].eligible);
  expect(copy.steps[0].id).not.toEqual(initial.phases[0].steps[0].id);
  await menuAction(root, "Settings: Last map", "Remove order");
  expect(current().phases).toEqual([initial.phases[0], copy]);
});

it("names the heroes an order is played with, and lets every hero back in", async () => {
  const heroes = ["Ana", "Echo"].map((name, index) => ({
    id: index + 1,
    name,
    group: null,
    imageSrc: null
  }));
  const { current, root, initial } = await mount("saved_16", [], undefined, heroes);
  await menuAction(root, "Settings: Every map", "Which heroes are played");
  await click(
    [...document.querySelectorAll("button[aria-pressed]")].find((tile) =>
      tile.textContent?.includes("Echo")
    )
  );
  await click(button("Choose 1"));
  expect(current().phases[0]).toEqual({ ...initial.phases[0], playable: [2] });
  expect(root.textContent).toContain("Only these are played: Echo");

  await menuAction(root, "Settings: Every map", "Allow every hero");
  expect(current()).toEqual(initial);
});

it("starts the later maps from a full copy and drops the first map's name on merge", async () => {
  const [discipline, kind, mode, saved] = orders.saved_17;
  const named = { ...saved, phases: [{ ...saved.phases[0], name: "Map 1" }] };
  const { current, root } = await mount("saved_17", [], [discipline, kind, mode, named]);
  await click(button("Different order from map 2", root));
  expect(current().phases[1].steps.map(({ action, actors }) => [action, actors])).toEqual(
    saved.phases[0].steps.map(({ action, actors }) => [action, actors])
  );
  await click(button("Same order on every map", root));
  expect(current()).toEqual(saved);
});

it("offers a later-map order only where maps are not settled in one pass", async () => {
  const [discipline, kind, , ruleset] = orders.map_slot_veto;
  const shared = await mount("map_bracket");
  expect(button("Different order from map 2", shared.root)).toBeUndefined();
  const slots = await mount("map_slot_veto", [], [discipline, kind, "slots", ruleset]);
  expect(button("Different order from map 2", slots.root)).toBeDefined();
});

it("adds a move before the decider and opens the new move", async () => {
  const { current, root } = await mount("valorant_vct_bo1");
  await click(button("Move", root));
  const { steps } = current().phases[0];
  expect(steps.slice(-3).map(({ action, actors }) => [action, actors])).toEqual([
    ["side_pick", "first"],
    ["ban", "first"],
    ["decider", "system"]
  ]);
  expect(moveCards(root).findIndex((card) => card.getAttribute("aria-expanded") === "true")).toBe(
    steps.length - 2
  );
});

it("puts an order for other maps where the first match still reaches it", async () => {
  const { current, root, initial } = await mount("saved_15");
  await menuAction(root, "Move order menu", "Add an order for other maps");
  expect(current().phases.map((lane) => lane.id)).toEqual([
    initial.phases[0].id,
    expect.any(String),
    initial.phases[1].id
  ]);
  expect(current().phases[1].when).toEqual({ type: "is_last_map", params: {} });
});

it("keeps keyboard focus on the moved move, then on what is left after a removal", async () => {
  const { root } = await mount("saved_15");
  const lane = (index: number) => root.querySelectorAll("section")[index];
  await click(moveCards(lane(0))[0]);
  await click(button("Move right", root));
  expect(moveCards(lane(1))).toHaveLength(2);
  expect(document.activeElement).toBe(moveCards(lane(1))[0]);
  await click(button("Move left", root));
  expect(document.activeElement).toBe(moveCards(lane(0))[0]);
  await click(button("Move right", root));
  await click(button("Remove move", root));
  expect(moveCards(lane(1))).toHaveLength(1);
  expect(document.activeElement).toBe(moveCards(lane(1))[0]);
  await click(moveCards(lane(1))[0]);
  await click(button("Remove move", root));
  expect(document.activeElement).toBe(button("Move", lane(1)));
});

it("does not offer hero picks, deciders, sides or assignments for an Overwatch hero ban", async () => {
  const { root } = await mount("saved_16");
  await click(moveCards(root.querySelector("section")!)[0]);
  const label = [...root.querySelectorAll("label")].find((node) => node.textContent === "What")!;
  await act(async () =>
    document
      .getElementById(label.htmlFor)!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
  );
  expect([...document.querySelectorAll('[role="option"]')].map((node) => node.textContent)).toEqual(
    ["Ban", "Protect"]
  );
});

it("marks only the move named by the issue and explains it under the editor", async () => {
  const { root } = await mount("saved_16", [
    {
      code: "count_range",
      message: "internal detail",
      path: "phases[0].steps[1].count",
      severity: "error"
    }
  ]);
  const moves = moveCards(root.querySelector("section")!);
  expect(moves[0].hasAttribute("aria-invalid")).toBe(false);
  expect(moves[1].getAttribute("aria-invalid")).toBe("true");
  expect(root.querySelector("li")?.textContent).toContain(
    "Order 1, move 2: Choose between 1 and 20"
  );
});

it("pastes a whole document without overwriting the current one on invalid input", async () => {
  const { changes, current, root } = await mount("saved_16");
  await click(root.querySelector('[aria-label="Move order menu"]'));
  await click(
    [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === "Paste JSON"
    )
  );
  const textarea = document.querySelector("textarea")!;
  async function fill(text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        textarea,
        text
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await fill("{");
  await click(button("Replace"));
  expect(changes).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not read the rules"
  );
  await fill(JSON.stringify(orders.saved_15[3]));
  await click(button("Replace"));
  expect(current()).toEqual(orders.saved_15[3]);
});
