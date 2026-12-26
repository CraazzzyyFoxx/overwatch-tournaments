// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BalancerPlayerRecord } from "@/types/balancer-admin.types";
import type { PlayerValidationState } from "@/components/balancer/balancer-page-helpers";
import { OW_METADATA } from "@/test/discipline-metadata";
import { BalancingPoolSidebar } from "./BalancingPoolSidebar";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.mock("@/components/PlayerRoleIcon", () => ({ default: () => null }));
vi.mock("@/components/DivisionIcon", () => ({ default: () => null }));
// The board is a closed dnd-kit dialog here; inlining it would load a second React copy under pnpm.
vi.mock("./PoolTriageBoard", () => ({ PoolTriageBoard: () => null }));

function player(id: number, battleTag: string, overrides: Partial<BalancerPlayerRecord> = {}): BalancerPlayerRecord {
  return {
    id,
    tournament_id: 80,
    application_id: id,
    identity: battleTag,
    identity_key: battleTag.toLowerCase(),
    additional_handles: [],
    user_id: id,
    role_entries_json: [
      { role: "support", subtype: null, priority: 1, division_number: 12, rank_value: 900, is_active: true, is_declared_active: true, ow_rank_value: null },
    ],
    is_flex: false,
    is_in_pool: true,
    admin_notes: null,
    ...overrides,
  };
}

const POOL_STATES: PlayerValidationState[] = [
  { player: player(1, "Aria#1111"), issues: [] },
  { player: player(2, "Borys#2222"), issues: [] },
  {
    player: player(3, "Cyrus#3333", { role_entries_json: [] }),
    issues: [{ code: "missing_ranked_role" }],
  },
  { player: player(4, "Dita#4444", { is_in_pool: false }), issues: [] },
];

const onSelectPlayer = vi.fn();
const onEditPlayer = vi.fn();

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

async function mount(props: Partial<ComponentProps<typeof BalancingPoolSidebar>> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <BalancingPoolSidebar
        allPlayerValidationStates={POOL_STATES}
        ontology={OW_METADATA}
        divisionGrid={{ tiers: [] }}
        applications={[]}
        selectedPlayerId={null}
        onSelectPlayer={onSelectPlayer}
        onEditPlayer={onEditPlayer}
        {...props}
      />,
    );
  });
  return container;
}

function click(node: Element | null | undefined) {
  if (!node) throw new Error("Expected a clickable node");
  return act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();
  });
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  return act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
  });
}

function searchInput(scope: Element) {
  // `SearchField` names the input through a real `<label>`, so the surface is
  // identified by its type, not by an `aria-label` the primitive doesn't set.
  return scope.querySelector<HTMLInputElement>("input[type='search']");
}

function pill(scope: Element, label: string) {
  return [...scope.querySelectorAll("button")].find((node) => node.textContent?.startsWith(label));
}

beforeEach(() => {
  document.body.innerHTML = "";
  onSelectPlayer.mockReset();
  onEditPlayer.mockReset();
});

describe("BalancingPoolSidebar", () => {
  it("filters the one visible list instead of opening a second results surface", async () => {
    const scope = await mount();
    const input = searchInput(scope);
    if (!input) throw new Error("Expected the pool search field");

    await type(input, "Borys");

    expect(scope.textContent).toContain("Borys#2222");
    expect(scope.textContent).not.toContain("Aria#1111");
    // The removed popover announced its own result header above the list it had just filtered.
    expect(scope.textContent).not.toContain("Quick results");
    expect(scope.querySelectorAll("input[type='search']")).toHaveLength(1);
  });

  it("offers no one-click include for an excluded player", async () => {
    const scope = await mount();

    expect(pill(scope, "Available")).toBeUndefined();
    await click(pill(scope, "Excluded"));

    expect(scope.textContent).toContain("Dita#4444");
    expect(scope.querySelector("[aria-label^='Include']")).toBeNull();
  });

  it("exposes the active filter as pressed state rather than colour alone", async () => {
    const scope = await mount();

    expect(pill(scope, "All")?.getAttribute("aria-pressed")).toBe("true");
    expect(pill(scope, "Ready")?.getAttribute("aria-pressed")).toBe("false");

    await click(pill(scope, "Ready"));

    expect(pill(scope, "Ready")?.getAttribute("aria-pressed")).toBe("true");
    expect(pill(scope, "All")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("spends a row on bulk actions only once something is selected", async () => {
    const scope = await mount();

    expect(scope.textContent).not.toContain("Select players for bulk actions");
    expect(scope.textContent).not.toContain("selected");

    await click(scope.querySelector("[aria-label='Select Aria#1111']"));

    expect(scope.textContent).toContain("1 selected");
    expect(scope.textContent).toContain("Select all 3");
  });

  it("opens the player's card from a keyboard-reachable control", async () => {
    const scope = await mount();
    const nameButton = [...scope.querySelectorAll("button")].find((node) =>
      node.getAttribute("title") === "Open Aria#1111's card",
    );

    await click(nameButton);

    expect(onSelectPlayer).toHaveBeenCalledWith(1);
  });

  it("goes straight to the ranks of a player who needs a fix, without their card", async () => {
    const scope = await mount();

    expect(scope.querySelector("[aria-label='Fix Aria#1111']")).toBeNull();
    await click(scope.querySelector("[aria-label='Fix Cyrus#3333']"));

    expect(onEditPlayer).toHaveBeenCalledWith(3);
    expect(onSelectPlayer).not.toHaveBeenCalled();
  });

  it("claims an empty pool neither while it loads nor when it could not be read", async () => {
    const claim = /\d|No approved registrations|No players/;
    const loading = await mount({ allPlayerValidationStates: [], isLoading: true });
    expect(loading.textContent).not.toMatch(claim);

    const onRetry = vi.fn();
    const failed = await mount({ allPlayerValidationStates: [], isFailed: true, onRetry });
    expect(failed.textContent).not.toMatch(claim);
    await click(pill(failed, "Retry"));
    expect(onRetry).toHaveBeenCalled();

    const toldElsewhere = await mount({ allPlayerValidationStates: [], isFailed: true });
    expect(toldElsewhere.textContent).not.toMatch(claim);
    expect(toldElsewhere.querySelector("[role=alert]")).toBeNull();
  });

  it("opens the player's card on one row click, but not from a row action", async () => {
    const scope = await mount();
    const row = [...scope.querySelectorAll("li")].find((node) =>
      node.textContent?.includes("Aria#1111"),
    );
    if (!row) throw new Error("Expected the Aria row");

    // The bulk-select control owns its clicks; the row must not open behind it.
    await click(row.querySelector("[role=checkbox]"));
    expect(scope.textContent).toContain("1 selected");
    expect(onSelectPlayer).not.toHaveBeenCalled();

    await click(row);

    expect(onSelectPlayer).toHaveBeenCalledWith(1);
  });

  it("does not open the player's card behind a command of their right-click menu", async () => {
    const scope = await mount();
    await act(async () => {
      scope
        .querySelector("[data-player-id='1']")
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
      await tick();
    });
    // The menu is in a portal, yet React bubbles its clicks to the row that rendered it.
    await click([...document.querySelectorAll("[role=menuitem]")].find((item) => item.textContent?.includes("Edit roles and ranks")));

    expect(onEditPlayer).toHaveBeenCalledWith(1);
    expect(onSelectPlayer).not.toHaveBeenCalled();
  });

  it("offers the rank filter when only excluded players are flagged, and lists them", async () => {
    const flagged: PlayerValidationState = {
      player: player(9, "Rhea#9999", { is_in_pool: false }),
      issues: [{ code: "rank_delta_warning" } as PlayerValidationState["issues"][number]]
    };
    const scope = await mount({
      allPlayerValidationStates: [POOL_STATES[0], flagged],
      workspaceBalancerConfig: { rank_delta_threshold: 300 } as ComponentProps<typeof BalancingPoolSidebar>["workspaceBalancerConfig"]
    });

    await click(pill(scope, "Rank Δ"));
    expect(scope.textContent).toContain("Rhea#9999");
  });

  it("sends nobody to the Excluded filter while no registration is approved", async () => {
    const scope = await mount({ allPlayerValidationStates: [] });
    expect(scope.textContent).toContain("No approved registrations yet");
    expect(scope.textContent).not.toContain("Excluded");
  });
});
