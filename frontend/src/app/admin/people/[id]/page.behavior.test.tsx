// @vitest-environment happy-dom
//
// The person hub (People › one identity). What is pinned here:
//  1. the `user.read` gate — the hub refuses instead of rendering empty tabs;
//  2. `?tab=` is the whole tab state: a deep link opens that tab directly and
//     an unknown value falls back to Profile, whose summary reads the career
//     through the Participations tab's own query;
//  3. the detail query lands under the EXACT key `breadcrumb-registry.ts`
//     declares for the `people` segment, which is the only reason the crumb
//     reads a person's name instead of "Details";
//  4. Participations is the old /admin/players table, scoped to one person —
//     the tournament-first column order, the pinned Tournament column and the
//     one Div · Rank cell, the person's name said once (in the header), and the
//     rule that a participation joins a team inside one tournament;
//  5. one action end to end: edit a participation through the shared form.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import PersonHubPage from "./page";

vi.mock("@/services/discipline.service", async () => (await import("@/test/discipline-metadata")).disciplineServiceMock);

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getUsers = vi.fn();
const getUserTournaments = vi.fn();
const getUserAchievements = vi.fn();
const getPlayerSubRoles = vi.fn();
const updatePlayer = vi.fn();
const createPlayer = vi.fn();
const deletePlayer = vi.fn();
const listUsersAll = vi.fn();
const getTournaments = vi.fn();
const getTeams = vi.fn();

let permitted = true;
let superuser = false;

vi.mock("@/lib/datetime/client", () => ({
  useFormatter: () => ({ dateTime: (value: Date) => value.toISOString() })
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    canAccessPermission: () => permitted,
    hasPermission: () => permitted,
    isSuperuser: superuser,
    isLoaded: true
  })
}));

vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (
    selector: (state: {
      currentWorkspaceId: number;
      getCurrentWorkspace: () => null;
    }) => unknown
  ) => selector({ currentWorkspaceId: 1, getCurrentWorkspace: () => null })
}));

// Rank history is a chart with its own suite; the hub only has to mount it.
vi.mock("@/components/RankHistory", () => ({ default: () => <div>Rank history</div> }));

vi.mock("@/services/admin.service", () => ({
  default: {
    getUsers: (...args: unknown[]) => getUsers(...args),
    getPlayerSubRoles: (...args: unknown[]) => getPlayerSubRoles(...args),
    updatePlayer: (...args: unknown[]) => updatePlayer(...args),
    createPlayer: (...args: unknown[]) => createPlayer(...args),
    deletePlayer: (...args: unknown[]) => deletePlayer(...args),
    getRankCollectionStatus: vi.fn().mockResolvedValue([]),
    triggerRankCollection: vi.fn(),
    getSubscriptionCollectionStatus: vi.fn().mockResolvedValue([]),
    getSubscriptionCheckLog: vi.fn().mockResolvedValue([]),
    triggerSubscriptionCollection: vi.fn(),
    uploadUserAvatar: vi.fn(),
    deleteUserAvatar: vi.fn(),
    updateUser: vi.fn()
  }
}));
vi.mock("@/services/user.service", () => ({
  default: {
    getUserTournaments: (...args: unknown[]) => getUserTournaments(...args),
    getUserAchievements: (...args: unknown[]) => getUserAchievements(...args),
    searchUsers: vi.fn().mockResolvedValue([])
  }
}));
vi.mock("@/services/rank.service", () => ({
  default: { getUserCurrentRanks: vi.fn().mockResolvedValue({ ranks: [] }) }
}));
vi.mock("@/services/rbac.service", () => ({
  rbacService: {
    listUsersAll: (...args: unknown[]) => listUsersAll(...args),
    getUser: vi.fn(),
    assignLinkedPlayer: vi.fn()
  }
}));
vi.mock("@/services/tournament.service", () => ({
  default: { getAll: (...args: unknown[]) => getTournaments(...args) }
}));
vi.mock("@/services/team.service", () => ({
  default: { getAll: (...args: unknown[]) => getTeams(...args) }
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));
vi.mock("@/app/actions/users", () => ({ revalidateUser: vi.fn() }));

const replace = vi.fn((url: string) => {
  window.history.replaceState(null, "", url);
  rerender?.();
});

let rerender: (() => void) | null = null;

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "42" }),
  usePathname: () => "/admin/people/42",
  useRouter: () => ({ replace, push: replace }),
  useSearchParams: () => new URLSearchParams(window.location.search)
}));

const PERSON = {
  id: 42,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: null,
  name: "nnniik#2515",
  avatar_url: null,
  social_accounts: []
};

const PARTICIPATIONS = [
  {
    id: 7,
    name: "MoonRise Mix Vol.4",
    workspace_id: 1,
    discipline: "overwatch",
    team_id: 3,
    team: "nnniik",
    players: [
      {
        id: 11,
        name: "nnniik#2515",
        role: { dimension: "player_role", role: "support" },
        rank: 1800,
        division: 9,
        user_id: 42,
        is_substitution: false,
        is_newcomer: true,
        is_newcomer_role: false,
        related_player_id: null
      }
    ],
    closeness: 0,
    placement: 3,
    count_teams: 8,
    won: 4,
    lost: 2,
    draw: 0,
    maps_won: 9,
    maps_lost: 5,
    division: 9,
    // The tournament's own effective grid: the crest comes from it, never from a fallback ladder.
    division_grid_version_id: 1,
    role: { dimension: "player_role", role: "support" }
  }
];
const GRID = {
  id: 1,
  tiers: [
    { number: 9, name: "Gold 1", slug: "gold-1", sort_order: 9, rank_min: 1500, rank_max: 1999, icon_url: "/divisions/gold-1.png" }
  ]
};
/** One game's career read: its rows and the grid they name. */
const career = (results: unknown[]) => ({ results, division_grid_versions: [GRID] });

const mounted: { root: Root; container: HTMLElement }[] = [];

async function settle(turns = 8, delayMs = 0) {
  for (let turn = 0; turn < turns; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, delayMs);
      await promise;
    });
  }
}

function Harness({ render }: Readonly<{ render: () => ReactNode }>) {
  const [, force] = useState(0);
  // Published from an effect, not during render: writing a module-scope binding
  // while rendering is a side effect the react-compiler rules reject.
  useEffect(() => {
    rerender = () => force((value) => value + 1);
  }, []);
  return <>{render()}</>;
}

async function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <Harness render={() => <PersonHubPage />} />
        </TooltipProvider>
      </QueryClientProvider>
    );
  });
  await settle();
  return { container, client };
}

async function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  await act(async () => {
    (element as HTMLElement).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle(3);
}

async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(2);
}

async function waitFor<T>(read: () => T | null | undefined | false, what: string): Promise<T> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const value = read();
    if (value) return value as T;
    await settle(1, 25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function button(text: string) {
  return Array.from(document.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === text
  );
}

function menuItem(text: string) {
  return Array.from(document.querySelectorAll('[role="menuitem"]')).find(
    (element) => element.textContent?.trim() === text
  );
}

/** `useIsMobile` reads `innerWidth`; `matchMedia` only carries its listener. */
function mockViewport(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  window.matchMedia = ((query: string) => ({
    matches: width < 768,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia;
}

function activeTab() {
  return document.querySelector('[aria-current="page"]')?.textContent?.trim();
}

function headerCells(container: HTMLElement) {
  // The table's width filler is `aria-hidden`; only data columns are asserted on.
  return Array.from(container.querySelectorAll("thead th:not([aria-hidden])"));
}

beforeEach(() => {
  permitted = true;
  superuser = false;
  replace.mockClear();
  getUsers.mockReset().mockResolvedValue({ results: [PERSON], total: 1, page: 1, per_page: -1 });
  // The server answers one game's career per read.
  getUserTournaments
    .mockReset()
    .mockImplementation(async (_id: number, discipline: string) =>
      career(PARTICIPATIONS.filter((row) => row.discipline === discipline))
    );
  getUserAchievements.mockReset().mockResolvedValue([]);
  getPlayerSubRoles.mockReset().mockResolvedValue([]);
  updatePlayer.mockReset().mockResolvedValue({});
  createPlayer.mockReset().mockResolvedValue({});
  deletePlayer.mockReset().mockResolvedValue(undefined);
  listUsersAll.mockReset().mockResolvedValue([]);
  getTournaments
    .mockReset()
    .mockResolvedValue({ results: [{ id: 7, name: "MoonRise Mix Vol.4" }], total: 1, page: 1, per_page: -1 });
  getTeams.mockReset().mockResolvedValue({ results: [], total: 0, page: 1, per_page: -1 });
  mockViewport(1280);
  window.history.replaceState(null, "", "/admin/people/42");
});

afterEach(async () => {
  await act(async () => {
    for (const { root, container } of mounted.splice(0)) {
      root.unmount();
      container.remove();
    }
  });
  document.body.innerHTML = "";
});

describe("person hub", () => {
  it("refuses without user.read", async () => {
    permitted = false;
    const { container } = await mount();

    expect(container.textContent).toContain("No access");
    expect(getUsers).not.toHaveBeenCalled();
  });

  it("tells an identity that does not exist from a list that failed to load", async () => {
    getUsers.mockResolvedValue({ results: [], total: 0, page: 1, per_page: -1 });
    const missing = await mount();
    expect(missing.container.textContent).toContain("No such player identity");

    getUsers.mockRejectedValueOnce(new Error("the list is down"));
    const { container } = await mount();
    expect(container.textContent).not.toContain("No such player identity");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("the list is down");
  });

  it("caches the person under the key the breadcrumb reads", async () => {
    const { client } = await mount();
    await waitFor(() => client.getQueryData(["admin", "person", 42]), "the person in the cache");

    expect(client.getQueryData<{ name: string }>(["admin", "person", 42])?.name).toBe(
      "nnniik#2515"
    );
  });

  it("defaults to Profile, whose summary names the latest tournament", async () => {
    const { container } = await mount();
    await waitFor(() => container.textContent?.includes("latest: MoonRise Mix Vol.4"), "the summary");

    expect(activeTab()).toBe("Profile");
    expect(container.textContent).toContain("Social identities");
    // The summary shares the tab's per-game reads instead of a second shape.
    expect(getUserTournaments).toHaveBeenCalledWith(42, "overwatch", 1);
  });

  it("opens ?tab=participations directly", async () => {
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();
    await waitFor(() => container.textContent?.includes("MoonRise Mix Vol.4"), "the participation");

    expect(activeTab()).toBe("Participations");
    // One read per installed game, in the person's workspace.
    expect(getUserTournaments).toHaveBeenCalledWith(42, "overwatch", 1);
    expect(getUserTournaments).toHaveBeenCalledWith(42, "lol", 1);
  });

  it("opens the merge on the person a request names, and drops them from the address when it closes", async () => {
    const target = { ...PERSON, id: 9, name: "Nova#2145" };
    getUsers.mockResolvedValue({ results: [PERSON, target], total: 2, page: 1, per_page: -1 });
    superuser = true;
    window.history.replaceState(null, "", "/admin/people/42?tab=ranks&merge=9&account=21&merge_account=none");
    await mount();

    const dialog = await waitFor(() => document.querySelector('[role="dialog"]'), "the merge dialog");
    // This person is deleted, the one with the history survives.
    expect(dialog.textContent).toContain("nnniik#2515");
    expect(dialog.querySelector("#merge-target-user")?.textContent).toContain("Nova#2145");

    await click(button("Cancel"));
    // Next re-renders on a history change; the mocked `useSearchParams` does not.
    await act(async () => rerender?.());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(window.location.search).toBe("?tab=ranks");
  });

  it.each([
    ["an unknown person", "merge=404&account=21&merge_account=22", true],
    ["the person themselves", "merge=42&account=21&merge_account=22", true],
    ["no id at all", "merge=nova&account=21&merge_account=22", true],
    ["no accounts", "merge=9", true],
    ["only one account", "merge=9&account=21", true],
    ["a malformed account", "merge=9&account=21&merge_account=22x", true],
    ["nobody as the asker", "merge=9&account=none&merge_account=22", true],
    ["anybody, for who may not merge", "merge=9&account=21&merge_account=22", false]
  ])("ignores a merge link that names %s", async (_who, query, mayMerge) => {
    getUsers.mockResolvedValue({ results: [PERSON, { ...PERSON, id: 9 }], total: 2, page: 1, per_page: -1 });
    superuser = mayMerge;
    window.history.replaceState(null, "", `/admin/people/42?${query}`);
    await mount();
    await settle();

    expect(activeTab()).toBe("Profile");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("falls back to Profile for a tab that does not exist", async () => {
    window.history.replaceState(null, "", "/admin/people/42?tab=nonsense");
    await mount();

    expect(activeTab()).toBe("Profile");
  });

  it("orders the participation columns tournament-first and pins the tournament", async () => {
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();
    await waitFor(() => container.textContent?.includes("MoonRise Mix Vol.4"), "the participation");

    expect(headerCells(container).map((cell) => cell.textContent?.trim())).toEqual([
      "Tournament",
      "Team",
      "Role",
      "Div · Rank",
      // The kebab column: the pencil+trash pair is gone, the header is sr-only.
      "Actions"
    ]);
    expect(headerCells(container)[0].getAttribute("data-sticky")).toBe("left");
    expect(container.querySelector("tbody tr")?.firstElementChild?.getAttribute("data-sticky")).toBe(
      "left"
    );
    // The roster row carries the person's own name: the hub header already says it.
    expect(container.querySelector("tbody")?.textContent).not.toContain("#2515");
  });

  it("drops the columns into a card on a narrow viewport", async () => {
    mockViewport(375);
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();

    // The table does not fit 375px, so it is not rendered at all and the card
    // names the facts that identify the row: tournament, team, role · rank.
    const card = await waitFor(
      () => Array.from(container.querySelectorAll("li")).find((item) => item.textContent?.includes("Support · 1800")),
      "the participation card"
    );
    expect(container.querySelector("thead")).toBeNull();
    expect(card.textContent).toContain("MoonRise Mix Vol.4");
    expect(card.textContent).toContain("nnniik");
    expect(card.textContent).not.toContain("#2515");
  });

  it("shows the division icon and the rank in one cell", async () => {
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();
    await waitFor(() => container.textContent?.includes("MoonRise Mix Vol.4"), "the participation");

    const divisionCell = container.querySelectorAll("tbody tr td")[3];
    expect(divisionCell.querySelector("img")).not.toBeNull();
    expect(divisionCell.textContent).toContain("1800");
  });

  it("keeps the sub-role and flags in the role cell, and a roster name only when it differs", async () => {
    const damageMain = { dimension: "player_role", role: "damage_main", parent: "damage" };
    getUserTournaments.mockImplementation(async (_id: number, discipline: string) =>
      discipline === "overwatch"
        ? career([
            {
              ...PARTICIPATIONS[0],
              role: damageMain,
              players: [{ ...PARTICIPATIONS[0].players[0], name: "Moon#1111", role: damageMain }]
            }
          ])
        : career([])
    );
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();
    await waitFor(() => container.querySelector('tbody [title="Damage"]'), "the Damage glyph");

    const [, teamCell, roleCell] = Array.from(container.querySelectorAll("tbody tr td"));
    expect(teamCell.textContent).toContain("Moon#1111");
    expect(roleCell.querySelector('[title="Damage"]')).not.toBeNull();
    expect(roleCell.textContent).toContain("Damage Main");
    expect(roleCell.querySelector('[aria-label="Newcomer"]')).not.toBeNull();
  });

  it("names a participation's role in the game of its own tournament", async () => {
    const mid = { dimension: "position", role: "mid" };
    getUserTournaments.mockImplementation(async (_id: number, discipline: string) =>
      discipline === "lol"
        ? career([{ ...PARTICIPATIONS[0], discipline: "lol", role: mid, players: [{ ...PARTICIPATIONS[0].players[0], role: mid }] }])
        : career([])
    );
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();
    await waitFor(() => container.querySelector('tbody [title="Mid"]'), "the League position");

    expect(container.querySelector('tbody [title="Support"]')).toBeNull();
  });

  it("edits a participation through the shared form", async () => {
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();
    await waitFor(() => container.textContent?.includes("MoonRise Mix Vol.4"), "the participation");

    await click(
      container.querySelector(
        'button[aria-label="Actions for MoonRise Mix Vol.4"]'
      )
    );
    await click(await waitFor(() => menuItem("Edit participation"), "the edit action"));

    const nameField = await waitFor(
      () => document.querySelector<HTMLInputElement>("#player-edit-name"),
      "the name field"
    );
    expect(nameField.value).toBe("nnniik#2515");
    expect(getPlayerSubRoles).toHaveBeenCalledWith({ workspace_id: 1, discipline: "overwatch" }, expect.any(AbortSignal));
    await type(nameField, "nnniik#9999");
    await click(button("Save"));

    expect(updatePlayer).toHaveBeenCalledWith(
      11,
      expect.objectContaining({ name: "nnniik#9999", role: { dimension: "player_role", role: "support" }, rank: 1800 })
    );
  });

  it("keeps a new participation blocked until it names a tournament and a team", async () => {
    window.history.replaceState(null, "", "/admin/people/42?tab=participations");
    const { container } = await mount();
    await waitFor(() => container.textContent?.includes("MoonRise Mix Vol.4"), "the participation");

    await click(button("Add participation"));
    // A player joins a team inside ONE tournament, so the team picker stays
    // inert until the tournament is chosen — the gate the old cross-tournament
    // players screen put on its Create button.
    const teamPicker = await waitFor(
      () => document.querySelector<HTMLButtonElement>("#player-create-team"),
      "the team picker"
    );
    expect(teamPicker.disabled).toBe(true);

    await click(button("Save"));
    expect(createPlayer).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Pick the tournament this participation belongs to.");
  });
});
