// @vitest-environment happy-dom
//
// One claim: a tiebreak metric can be turned OFF, not only moved.
//
// The section used to render `tiebreak_order` as a fixed list of every metric
// the catalogue knows, with arrows and nothing else — so "we do not use
// Buchholz here" was unsayable, and an organizer's only lever was to sink the
// metric to the bottom where it still decided the odd pair. Absence from
// `tiebreak_order` IS the disabled state the engine reads, so the switch writes
// exactly that: the metric leaves the saved list.
//
// Pinned through the REAL save mutation (`adminService.updateStage`), because
// the claim is about the payload, not about a checkbox changing colour. Also
// pinned: the step the engine owns rather than the editor — `points` is forced
// first and cannot be switched off.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Stage } from "@/types/tournament.types";

import BracketTabPage from "./page";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getStages = vi.fn();
const getTournament = vi.fn();
const getStagesProgress = vi.fn();
const updateStage = vi.fn();
const getTeams = vi.fn();

vi.mock("@/services/admin.service", () => ({
  default: {
    getStages: (...args: unknown[]) => getStages(...args),
    getTournament: (...args: unknown[]) => getTournament(...args),
    getStagesProgress: (...args: unknown[]) => getStagesProgress(...args),
    updateStage: (...args: unknown[]) => updateStage(...args),
    applyStageBestOf: vi.fn(),
    getStagePlannedRounds: vi.fn().mockResolvedValue([])
  }
}));

vi.mock("@/services/team.service", () => ({
  default: { getAll: (...args: unknown[]) => getTeams(...args) }
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canAccessPermission: () => true, isSuperuser: true })
}));

vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/admin/tournaments/84/bracket",
  useParams: () => ({ id: "84" }),
  useSearchParams: () => new URLSearchParams("stage=10")
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: unknown;
    prefetch?: boolean | null;
  }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  )
}));

// Partial: the Settings page's bracket preview and round schedule observe
// `useHubEncountersQuery`, which reads the real key factory from this module.
vi.mock("@/lib/tournament/workspace-query-keys", async (importOriginal) => ({
  ...((await importOriginal()) as object),
  invalidateTournamentWorkspace: vi.fn()
}));

// Radix's Checkbox measures its hidden form input, and the Select reaches for
// pointer-capture APIs happy-dom does not implement.
for (const [name, value] of Object.entries({
  hasPointerCapture: () => false,
  setPointerCapture: () => undefined,
  releasePointerCapture: () => undefined,
  scrollIntoView: () => undefined
})) {
  if (!(name in Element.prototype)) {
    Object.defineProperty(Element.prototype, name, { value, writable: true });
  }
}
if (!("ResizeObserver" in globalThis)) {
  Object.defineProperty(globalThis, "ResizeObserver", {
    writable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  });
}

/** A round robin with no saved order, so the editor shows the RR defaults. */
function roundRobinStage(): Stage {
  return {
    id: 10,
    tournament_id: 84,
    name: "Groups",
    description: null,
    stage_type: "round_robin",
    max_rounds: 5,
    order: 0,
    node_id: 1,
    status: "live",
    ranking_preset: null,
    tiebreak_order: null,
    scoring: {
      win: null,
      draw: null,
      loss: null,
      preset: "points",
      columns: [{ key: "score", label: "Счёт", public: true, better: "higher" }],
      placement_points: [],
      formula: "score"
    },
    swiss_bye_points: null,
    swiss_qualify_wins: null,
    swiss_eliminate_losses: null,
    de_grand_final_type: "no_reset",
    seed_ranking: "slot",
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    challonge_id: null,
    challonge_slug: null,
    items: []
  } as unknown as Stage;
}

/** What `defaultTiebreakOrder("round_robin")` puts in the editor on mount. */
const RR_DEFAULT = [
  "points",
  "head_to_head",
  "median_buchholz",
  "match_wins",
  "score_differential",
  "buchholz"
];

let container: HTMLDivElement;
let root: Root;

async function settle(times = 12) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function mount(stage = roundRobinStage()) {
  getStages.mockResolvedValue([stage]);
  getTournament.mockResolvedValue({ id: 84, name: "Cup" });
  getStagesProgress.mockResolvedValue([]);
  getTeams.mockResolvedValue({ results: [] });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <BracketTabPage />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  await settle();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    (element as HTMLElement).click();
  });
  await settle(4);
}

/** The on/off control of one metric, on or off the ordered list. */
function toggle(label: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[role="checkbox"][aria-label="Use ${label}"]`
  );
  if (!element) throw new Error(`no on/off control for "${label}"`);
  return element;
}

function moveButtons(label: string): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      `[aria-label="Move ${label} up"], [aria-label="Move ${label} down"]`
    )
  ];
}

async function save() {
  const button = [...document.querySelectorAll<HTMLElement>("button")].find(
    (element) => (element.textContent ?? "").trim() === "Save changes"
  );
  if (!button) throw new Error("no save control");
  await click(button);
}

function savedOrder(): string[] {
  const [, payload] = updateStage.mock.calls[0] as [number, { tiebreak_order: string[] }];
  return payload.tiebreak_order;
}

beforeEach(() => {
  vi.clearAllMocks();
  if (root) {
    act(() => root.unmount());
    container.remove();
  }
  updateStage.mockResolvedValue(roundRobinStage());
});

describe("Stage editor tiebreakers, per-metric on/off", () => {
  it("opts into Progressive Score after both Buchholz metrics, without changing Swiss defaults", async () => {
    await mount({ ...roundRobinStage(), stage_type: "swiss" });

    expect(toggle("Progressive Score").getAttribute("aria-checked")).toBe("false");
    await click(toggle("Progressive Score"));
    await save();

    expect(savedOrder()).toEqual([
      "points",
      "median_buchholz",
      "buchholz",
      "progressive_score",
      "match_wins",
      "score_differential",
      "head_to_head"
    ]);
  });

  it("inserts after the last enabled Buchholz without moving the other metrics", async () => {
    await mount({
      ...roundRobinStage(),
      stage_type: "swiss",
      tiebreak_order: ["points", "buchholz", "head_to_head", "median_buchholz", "match_wins"]
    });

    await click(toggle("Progressive Score"));
    await save();

    expect(savedOrder()).toEqual([
      "points",
      "buchholz",
      "head_to_head",
      "median_buchholz",
      "progressive_score",
      "match_wins"
    ]);
  });

  it("can turn off Progressive Score without restoring disabled Buchholz metrics", async () => {
    await mount({
      ...roundRobinStage(),
      stage_type: "swiss",
      tiebreak_order: ["points", "progressive_score", "head_to_head"]
    });

    await click(toggle("Progressive Score"));
    await save();

    expect(savedOrder()).toEqual(["points", "head_to_head"]);
  });

  it("edits a saved Progressive Score in place instead of restoring its suggested position", async () => {
    await mount({
      ...roundRobinStage(),
      stage_type: "swiss",
      tiebreak_order: ["points", "progressive_score", "match_wins", "buchholz"]
    });

    await click(moveButtons("Progressive Score")[1]);
    await save();

    expect(savedOrder()).toEqual(["points", "match_wins", "progressive_score", "buchholz"]);
  });

  it("resets a custom Swiss order to a preset without Progressive Score", async () => {
    await mount({
      ...roundRobinStage(),
      stage_type: "swiss",
      tiebreak_order: ["points", "progressive_score"]
    });

    const reset = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === en.adminBracket.settings.resetDefaults
    );
    if (!reset) throw new Error("no preset reset control");
    await click(reset);
    expect(toggle("Progressive Score").getAttribute("aria-checked")).toBe("false");
    await save();

    expect(savedOrder()).not.toContain("progressive_score");
    expect(savedOrder()).toContain("buchholz");
  });

  it("saves the full default order while nothing is switched off", async () => {
    await mount();

    // A no-op section still has to produce the order the engine will use, or
    // "disabled" below would be indistinguishable from "never rendered".
    await click(moveButtons(en.common.tiebreakerMetrics.match_wins)[0]);
    await save();

    expect(updateStage).toHaveBeenCalledTimes(1);
    expect(savedOrder()).toEqual([
      "points",
      "head_to_head",
      "match_wins",
      "median_buchholz",
      "score_differential",
      "buchholz"
    ]);
  });

  it("drops a switched-off metric from the saved order", async () => {
    await mount();

    await click(toggle("Buchholz"));
    await click(toggle(en.common.tiebreakerMetrics.match_wins));
    await save();

    expect(updateStage).toHaveBeenCalledTimes(1);
    expect(savedOrder()).toEqual([
      "points",
      "head_to_head",
      "median_buchholz",
      "score_differential"
    ]);
    // Absence is the whole mechanism: no "enabled: false" flag rides along.
    expect(savedOrder()).not.toContain("buchholz");
    expect(savedOrder()).not.toContain("match_wins");
  });

  it("keeps a switched-off metric reachable and restores it on the way back", async () => {
    await mount();

    await click(toggle("Median Buchholz"));
    // Still on screen — off the ordered list, but offered again.
    expect(toggle("Median Buchholz").getAttribute("aria-checked")).toBe("false");

    await click(toggle("Median Buchholz"));
    await save();

    // Re-enabled metrics land last, where the arrows can lift them again.
    expect(savedOrder()).toEqual([
      "points",
      "head_to_head",
      "match_wins",
      "score_differential",
      "buchholz",
      "median_buchholz"
    ]);
    expect([...savedOrder()].sort()).toEqual([...RR_DEFAULT].sort());
  });

  it("refuses to switch off points: it is the ranking metric, not a tiebreaker", async () => {
    await mount();

    expect(toggle("Points").hasAttribute("disabled")).toBe(true);
    await click(toggle("Points"));

    expect(toggle("Points").getAttribute("aria-checked")).toBe("true");
    // Nothing changed, so there is nothing to save.
    await click(moveButtons(en.common.tiebreakerMetrics.match_wins)[0]);
    await save();
    expect(savedOrder()[0]).toBe("points");
  });
});
