// @vitest-environment happy-dom
//
// Registration › Ranks. What is pinned here:
//   1. a suggestion goes into the field, and what the fields show is what is saved;
//   2. what the organizer typed outlives a refetch, a search and a failed save;
//   3. the button says how many players it saves and whether any joins the balancer;
//   4. the keyboard walks the fields, and leaves them for the suggestions.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type {
  RegistrationRankAutofillPlayer,
  RegistrationRankAutofillRole
} from "@/types/balancer-admin.types";
import RankAutofillPage from "./RankAutofillPage";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const preview = vi.fn();
const apply = vi.fn();
let discipline = "overwatch";

vi.mock("@/services/balancer-admin.service", () => ({
  default: {
    previewRegistrationRankAutofill: (...args: unknown[]) => preview(...args),
    applyRegistrationRankAutofill: (...args: unknown[]) => apply(...args)
  }
}));
vi.mock("@/services/admin.service", () => ({
  default: {
    getTournament: async () => ({ id: 80, workspace_id: 1, discipline, division_grid_version_id: 5 })
  }
}));
vi.mock("@/services/discipline.service", async () => {
  const { disciplineServiceMock } = await import("@/test/discipline-metadata");
  return {
    default: {
      ...disciplineServiceMock.default,
      metadata: async (axis: unknown, code: string) => {
        // A game whose organizers enter every rank by hand.
        if (code !== "valorant") return disciplineServiceMock.default.metadata(axis, code);
        const base = await disciplineServiceMock.default.metadata(axis, "overwatch");
        const capabilities = { ...base.discipline.capabilities, native_rank_collection: false };
        return { ...base, discipline: { ...base.discipline, code, capabilities } };
      }
    }
  };
});
vi.mock("@/hooks/useCurrentWorkspace", () => {
  const tier = (number: number, rank_min: number, rank_max: number | null) => ({
    id: number,
    number,
    name: `Division ${number}`,
    slug: `d${number}`,
    sort_order: number,
    rank_min,
    rank_max,
    icon_url: `/d${number}.png`
  });
  const grid = { tiers: [tier(1, 3000, null), tier(2, 2000, 2999), tier(3, 1000, 1999)] };
  return {
    useDivisionGrid: () => grid,
    useTournamentDivisionGridVersion: () => grid,
    useCurrentWorkspaceId: () => 1
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));

function role(code: string, overrides: Partial<RegistrationRankAutofillRole> = {}): RegistrationRankAutofillRole {
  return {
    role: { dimension: "player_role", role: code, parent: null },
    current_rank_value: null,
    parsed_rank_value: null,
    action: "missing_rank",
    reason: null,
    platform: null,
    division: null,
    tier: null,
    season: null,
    captured_at: null,
    source: "analytics",
    division_history_rank_value: null,
    ow_rank_value: null,
    ow_current_rank_value: null,
    ow_peak_rank_value: null,
    analytics_rank_value: null,
    used_source: null,
    native_rank_value: null,
    best_rank_value: null,
    previous_rank_value: null,
    previous_tournament_name: null,
    ...overrides
  };
}

function player(
  registration_id: number,
  display_name: string,
  roles: RegistrationRankAutofillRole[],
  overrides: Partial<RegistrationRankAutofillPlayer> = {}
): RegistrationRankAutofillPlayer {
  return {
    registration_id,
    display_name,
    identity: null,
    status: "skipped",
    reason: null,
    will_add_to_balancer: false,
    balancer_reason: null,
    can_join_balancer: true,
    roles,
    ...overrides
  };
}

/** Ana is saved and in the pool, Bob starts with the chain's pick, Cat has nothing to go by. */
const PLAYERS = [
  player(
    1,
    "Ana",
    [
      role("tank", {
        current_rank_value: 2500,
        native_rank_value: 2000,
        best_rank_value: 3000,
        previous_rank_value: 2400,
        previous_tournament_name: "Autumn Cup"
      })
    ],
    { can_join_balancer: false }
  ),
  player(2, "Bob", [
    role("damage", { parsed_rank_value: 3100, used_source: "ow", native_rank_value: 3000 }),
    role("support", { parsed_rank_value: 1200, used_source: "analytics" })
  ]),
  player(3, "Cat", [role("tank")])
];

const response = (players: RegistrationRankAutofillPlayer[]) => ({ players, ow_value: "composite" });

let container: HTMLDivElement;

async function settle(times = 4) {
  for (let turn = 0; turn < times; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

let client: QueryClient;

async function render() {
  container = document.createElement("div");
  document.body.appendChild(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider client={client}>
          <RankAutofillPage tournamentId={80} registrationNodeId={7} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  await settle();
}

const field = (who: string) =>
  container.querySelector<HTMLInputElement>(`input[aria-label="Rank: ${who}"]`)!;
const suggestion = (start: string) =>
  [...container.querySelectorAll("button")].find((node) =>
    node.getAttribute("aria-label")?.startsWith(start)
  );
const checkbox = (label: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')].find(
    (node) => (node.getAttribute("aria-label") ?? node.closest("label")?.textContent) === label
  )!;
const saveButton = () =>
  [...container.querySelectorAll("button")].find((node) => node.textContent?.startsWith("Save"));

async function click(node: Element | undefined) {
  await act(async () => (node as HTMLElement).click());
  await settle(2);
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(key: string) {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

const sent = () => apply.mock.calls.at(-1)?.[2];

beforeEach(() => {
  discipline = "overwatch";
  preview.mockReset().mockResolvedValue(response(PLAYERS));
  apply.mockReset().mockResolvedValue({ role_updates: 1, balancer_additions: 0 });
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the fields", () => {
  it("start with the saved rank, else the chain's pick, and say what is not saved yet", async () => {
    await render();

    expect(field("Ana, Tank").value).toBe("2500");
    expect(field("Bob, Damage").value).toBe("3100");
    expect(field("Cat, Tank").value).toBe("");
    const change = (who: string) => field(who).closest("tr")!.lastElementChild!.textContent;
    expect(change("Ana, Tank")).toBe("");
    expect(change("Bob, Damage")).toBe("new");
    expect(change("Cat, Tank")).toBe("enter a rank");
  });

  it("take a pressed suggestion, and the save sends exactly what they show", async () => {
    await render();
    await click(suggestion("Last tournament, Autumn Cup: 2400"));
    expect(field("Ana, Tank").value).toBe("2400");
    expect(field("Ana, Tank").closest("tr")!.lastElementChild!.textContent).toBe("was 2500");

    await type(field("Bob, Damage"), "3333");
    await click(saveButton());

    expect(apply.mock.calls.at(-1)?.slice(0, 2)).toEqual([80, 7]);
    expect(sent()).toMatchObject({ registration_ids: [1, 2], add_to_balancer: true });
    expect(
      sent().ranks.map((rank: { registration_id: number; role: { role: string }; rank_value: number }) => [
        rank.registration_id,
        rank.role.role,
        rank.rank_value
      ])
    ).toEqual([
      [1, "tank", 2400],
      [2, "damage", 3333],
      [2, "support", 1200]
    ]);
  });

  it("show no native columns in a game whose ranks nobody collects", async () => {
    discipline = "valorant";
    await render();

    expect([...container.querySelectorAll("th")].map((node) => node.textContent)).toEqual([
      "Player",
      "Role",
      "Last tournament",
      "Rank",
      "Change"
    ]);
    expect(suggestion("Best")).toBeUndefined();
  });
});

describe("what the organizer typed", () => {
  it("outlives a refetch and a search", async () => {
    await render();
    await type(field("Cat, Tank"), "1500");

    preview.mockResolvedValue(response([PLAYERS[0], PLAYERS[1], player(3, "Cat", [role("tank", { parsed_rank_value: 2200 })])]));
    await act(async () => void (await client.refetchQueries()));
    await settle();
    expect(field("Cat, Tank").value).toBe("1500");

    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search players…"], input[type="search"]')!;
    await type(search, "ana");
    expect(field("Cat, Tank")).toBeNull();
    // Hidden by the search, not dropped from the save.
    expect(saveButton()?.textContent).toContain(": 2");
    await type(search, "");
    expect(field("Cat, Tank").value).toBe("1500");
  });

  it("stays in the fields when the save is refused, with the reason beside the button", async () => {
    await render();
    await type(field("Cat, Tank"), "1500");
    apply.mockRejectedValue(new Error("nope"));
    await click(saveButton());

    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(field("Cat, Tank").value).toBe("1500");
    expect(field("Bob, Damage").value).toBe("3100");
    expect(saveButton()).toBeDefined();
  });

  it("is dropped once saved, so a rank someone changes later is not written over", async () => {
    await render();
    await type(field("Ana, Tank"), "2600");
    const saved = (rank: number) =>
      response([player(1, "Ana", [role("tank", { current_rank_value: rank })], { can_join_balancer: false })]);
    preview.mockResolvedValue(saved(2600));
    await click(saveButton());
    await settle();
    expect(saveButton()).toBeUndefined();

    preview.mockResolvedValue(saved(2700));
    await act(async () => void (await client.refetchQueries()));
    await settle();
    expect(field("Ana, Tank").value).toBe("2700");
    expect(saveButton()).toBeUndefined();
  });
});

describe("the save button", () => {
  it("counts the selected players and names the balancer only when someone joins it", async () => {
    await render();
    // Ana needs nothing and Cat has no rank: Bob alone, and both his roles have one.
    expect(saveButton()?.textContent).toBe("Save and add to balancer: 1");

    await type(field("Ana, Tank"), "2600");
    expect(saveButton()?.textContent).toBe("Save and add to balancer: 2");

    await click(checkbox("Select Bob"));
    expect(saveButton()?.textContent).toBe("Save: 1");

    await click(checkbox("Select Bob"));
    await click(checkbox("Add ready players to the balancer"));
    expect(saveButton()?.textContent).toBe("Save: 2");
    await click(saveButton());
    expect(sent()).toMatchObject({ registration_ids: [1, 2], add_to_balancer: false });
  });
});

describe("the keyboard", () => {
  it("walks the fields with Enter and the arrows, and leaves them for the suggestions", async () => {
    await render();
    await act(async () => field("Ana, Tank").focus());
    await press("Enter");
    expect(document.activeElement).toBe(field("Bob, Damage"));
    await press("ArrowDown");
    expect(document.activeElement).toBe(field("Bob, Support"));
    await press("ArrowUp");
    // The whole number is selected on focus, so the caret is at its start.
    await press("ArrowLeft");
    expect(document.activeElement).toBe(suggestion("Now: 3000"));
    await press("ArrowRight");
    expect(document.activeElement).toBe(field("Bob, Damage"));

    // Tab visits the fields only.
    const stops = [...container.querySelectorAll<HTMLElement>("tbody button, tbody input")];
    expect(stops.filter((node) => node.tabIndex >= 0).every((node) => node.tagName === "INPUT")).toBe(true);
  });
});
