// @vitest-environment happy-dom
//
// The home's own line: at most two next steps over the matches, the deadline first, and a match told by a card is not
// told again by the first cell under it. Somebody with no match at all gets the newcomer's panel instead.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useWorkspaceStore } from "@/stores/workspace.store";

import { MyPanel } from "./MyPanel";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getActive = vi.fn();
vi.mock("@/services/tournament.service", () => ({
  default: { getActive: (...args: unknown[]) => getActive(...args) }
}));
const getMyRegistration = vi.fn();
vi.mock("@/services/registration.service", () => ({
  default: { getMyRegistration: (...args: unknown[]) => getMyRegistration(...args) }
}));
const getAll = vi.fn();
vi.mock("@/services/encounter.service", () => ({
  default: { getAll: (...args: unknown[]) => getAll(...args) }
}));
const listMixes = vi.fn();
vi.mock("@/services/custom-game.service", async (original) => ({
  ...(await original<object>()),
  customGameService: { list: (...args: unknown[]) => listMixes(...args) }
}));
const preferences = vi.fn();
const updatePreferences = vi.fn();
vi.mock("@/services/notification.service", () => ({
  default: {
    preferences: () => preferences(),
    updatePreferences: (body: unknown) => updatePreferences(body)
  }
}));
vi.mock("@/components/ui/sidebar", () => ({ useSidebar: () => ({ state: "expanded" }) }));
vi.mock("@/hooks/useFavoritePlayers", () => ({ useFavoritePlayers: () => ({ favoritePlayers: [] }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const COPY = en.registration.nextStep;
const PLAYER_ID = 7;

const tournament = (id: number, node: string, formation: string) => ({
  id,
  workspace_id: 3,
  name: `Cup ${id}`,
  slug: `cup-${id}`,
  status: "live",
  start_date: "2026-12-26T10:00:00Z",
  stages: [],
  flow_nodes: [
    { id: id * 10, kind: "registration", name: "Sign-up", status: node, config: { check_in: true }, schedule: [] },
    {
      id: id * 10 + 1,
      kind: "formation",
      name: "Teams",
      status: formation,
      config: { mode: "balancer" },
      schedule: [],
      pool_registration_node_ids: [id * 10]
    }
  ]
});
const WAITING = tournament(1, "open", "draft");
const PLAYING = tournament(2, "closed", "completed");
const CHECK_IN = tournament(3, "check_in", "draft");

const encounter = (id: number, opponent: string) => ({
  id,
  round: 1,
  best_of: 3,
  stage_id: null,
  status: "open",
  is_live: false,
  scheduled_at: null,
  teams: [
    {
      id: id * 10,
      slot: 1,
      team_id: 1,
      name: "Alpha",
      score: 0,
      team: { id: 1, name: "Alpha", players: [{ id: 9, user_id: PLAYER_ID, is_substitution: false }] }
    },
    { id: id * 10 + 1, slot: 2, team_id: 2, name: opponent, score: 0, team: null }
  ]
});

let container: HTMLDivElement;
let root: Root;
let upcoming: ReturnType<typeof encounter>[];
/** What the preferences endpoint holds; a write merges into it. */
let stored: { discord_linked: boolean; discord_dm: { invites: boolean }; tournament_news: boolean };
let leadId: Promise<number | null>;

const mix = (id: number, self_signup: "pool" | "closed" = "pool", workspace_id = 3) => ({
  id,
  workspace_id,
  name: `Mix ${id}`,
  self_signup,
  created_at: new Date().toISOString(),
  starts_at: null,
  last_match_at: null,
  matches_count: 0,
  lobbies: []
});

beforeEach(() => {
  vi.clearAllMocks();
  upcoming = [encounter(501, "Beta"), encounter(777, "Gamma")];
  getActive.mockResolvedValue({ results: [WAITING, PLAYING, CHECK_IN] });
  getMyRegistration.mockImplementation((id: number) =>
    Promise.resolve({ id, user_id: PLAYER_ID, status: "approved", checked_in: id === PLAYING.id })
  );
  getAll.mockImplementation((...args: unknown[]) => {
    const filters = args[7] as { status?: string };
    if (args[2] === PLAYING.id) return Promise.resolve({ results: [encounter(501, "Beta")] });
    return Promise.resolve({ results: filters.status === "upcoming" ? upcoming : [] });
  });
  leadId = Promise.resolve(null);
  listMixes.mockResolvedValue({ items: [] });
  stored = { discord_linked: true, discord_dm: { invites: true }, tournament_news: false };
  preferences.mockImplementation(async () => stored);
  updatePreferences.mockImplementation(async (body: { tournament_news: boolean }) => (stored = { ...stored, ...body }));
  useWorkspaceStore.setState({
    isLoading: false,
    workspaces: [
      { id: 3, name: "Rivals", slug: "rivals", is_hidden: false, verification_status: "verified" },
      { id: 4, name: "Unknown", slug: "unknown", is_hidden: false, verification_status: "unverified" }
    ] as never
  });
  useAccountSettingsModalStore.setState({ isOpen: false });
  const player = { playerId: PLAYER_ID };
  useAuthProfileStore.setState({
    status: "authenticated",
    user: { id: 5, linkedPlayers: [player], primaryLinkedPlayer: player, workspaces: [] } as never,
    error: undefined
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <MyPanel leadId={leadId} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
}

async function settle() {
  for (let tick = 0; tick < 8; tick += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

const cards = () => Array.from(container.querySelectorAll("h3"), (title) => title.textContent);
const firstCell = () => container.querySelector("ul.grid > li");

it("shows two steps at most: the check-in, then the match", async () => {
  await mount();
  expect(cards()).toEqual([COPY.checkIn.title, "Alpha vs Beta"]);
});

it("gives the first cell the next match no card shows", async () => {
  await mount();
  expect(firstCell()?.textContent).toContain("Gamma");
});

it("says there is no other match when the card holds the only one", async () => {
  upcoming = [encounter(501, "Beta")];
  await mount();
  expect(firstCell()?.textContent).toBe(en.nav.app.noOther);
});

it("keeps the cell as it was for a player with no step", async () => {
  getMyRegistration.mockResolvedValue(null);
  await mount();
  expect(cards()).toEqual([]);
  expect(firstCell()?.textContent).toContain("Beta");
});

it("asks a guest's page for nothing", async () => {
  useAuthProfileStore.setState({ status: "anonymous", user: undefined, error: undefined });
  await mount();
  expect(container.textContent).toBe("");
  expect(getActive).not.toHaveBeenCalled();
  expect(getMyRegistration).not.toHaveBeenCalled();
  expect(preferences).not.toHaveBeenCalled();
  expect(listMixes).not.toHaveBeenCalled();
});

describe("somebody with no match at all", () => {
  const NEW = en.home.newcomer;
  const SECOND = tournament(4, "open", "draft");
  const THIRD = tournament(5, "open", "draft");

  beforeEach(() => {
    upcoming = [];
    getMyRegistration.mockResolvedValue(null);
  });

  const title = () => container.querySelector("h2")?.textContent;
  const links = () => Array.from(container.querySelectorAll("li a"), (link) => link.getAttribute("href"));
  const button = () => container.querySelector<HTMLButtonElement>("button[aria-busy]")!;
  const isMain = () => button().dataset.variant === "default";
  const press = async (element: HTMLElement) => {
    await act(async () => element.click());
    await settle();
  };

  it("is offered two open tournaments and the mixes taking players", async () => {
    getActive.mockResolvedValue({ results: [PLAYING, WAITING, SECOND, THIRD, CHECK_IN] });
    listMixes.mockResolvedValue({ items: [mix(7), mix(8, "closed")] });
    await mount();

    expect(title()).toBe(NEW.title);
    expect(links()).toEqual(["/tournaments/cup-1", "/tournaments/cup-4", "/balancer/mix/7"]);
    expect(container.textContent).not.toContain(en.nav.app.noNext);
    expect(isMain()).toBe(false);
    // A community nobody checked is not in the directory, so its mixes are not asked for.
    expect(listMixes.mock.calls.map(([workspaceId]) => workspaceId)).toEqual([3]);
  });

  it("does not repeat the tournament the feed opens with, nor call it nothing", async () => {
    leadId = Promise.resolve(WAITING.id);
    getActive.mockResolvedValue({ results: [WAITING, SECOND] });
    await mount();
    expect(links()).toEqual(["/tournaments/cup-4"]);

    act(() => root.unmount());
    root = createRoot(container);
    getActive.mockResolvedValue({ results: [WAITING] });
    await mount();
    expect(links()).toEqual([]);
    expect(container.textContent).toContain("Registration for Cup 1 is open");
    expect(container.textContent).not.toContain(NEW.none);
  });

  it("makes the switch the main thing when nothing is open, and keeps what it was set to", async () => {
    getActive.mockResolvedValue({ results: [PLAYING] });
    await mount();
    expect(container.textContent).toContain(NEW.none);
    expect(button().textContent).toBe(NEW.tell);
    expect(isMain()).toBe(true);
    expect(container.textContent).toContain(NEW.where.discord);

    await press(button());
    expect(updatePreferences).toHaveBeenLastCalledWith({ tournament_news: true });
    expect(button().textContent).toBe(NEW.stop);

    // A reload.
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(NEW.on);
    expect(button().textContent).toBe(NEW.stop);

    await press(button());
    expect(updatePreferences).toHaveBeenLastCalledWith({ tournament_news: false });
    expect(button().textContent).toBe(NEW.tell);
  });

  it("is not kept waiting by an announced tournament whose intake has not opened", async () => {
    getActive.mockResolvedValue({ results: [tournament(6, "draft", "draft")] });
    await mount();
    expect(title()).toBe(NEW.title);
    expect(container.textContent).toContain(NEW.none);
    expect(getMyRegistration).not.toHaveBeenCalled();
  });

  it("waits for the viewer's entry in every intake, not only the open one", async () => {
    const [signUp, formation] = WAITING.flow_nodes;
    const DAY_1 = 12;
    getActive.mockResolvedValue({
      results: [{ ...WAITING, flow_nodes: [signUp, formation, { ...signUp, id: DAY_1, status: "check_in" }] }]
    });
    const dayOne = (answer: () => Promise<unknown>) =>
      getMyRegistration.mockImplementation((_id: number, nodeId: number) =>
        nodeId === DAY_1 ? answer() : Promise.resolve(null)
      );

    dayOne(() => new Promise(() => {}));
    await mount();
    expect(title()).toBeUndefined();

    act(() => root.unmount());
    root = createRoot(container);
    dayOne(() => Promise.reject(new Error("down")));
    await mount();
    expect(title()).toBe(en.nav.app.mine);

    act(() => root.unmount());
    root = createRoot(container);
    dayOne(() => Promise.resolve(null));
    await mount();
    expect(title()).toBe(NEW.title);
  });

  it("shows what was saved even when reading it again fails", async () => {
    await mount();
    preferences.mockRejectedValue(new Error("down"));
    await press(button());
    expect(button().textContent).toBe(NEW.stop);
  });

  it("says the message stays on the site without Discord, and offers to link it", async () => {
    stored = { ...stored, discord_linked: false };
    await mount();
    expect(container.textContent).toContain(NEW.where.site);
    const link = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === NEW.linkDiscord)!;
    await press(link);
    expect(useAccountSettingsModalStore.getState()).toMatchObject({ isOpen: true, activeTab: "profile" });
  });

  it("does not promise Discord to somebody who turned its messages off", async () => {
    stored = { ...stored, tournament_news: true, discord_dm: { invites: false } };
    await mount();
    expect(container.textContent).toContain(NEW.where.muted);
  });

  it("does not take a failed read for an empty one", async () => {
    const failing = (what: "upcoming" | "completed") =>
      getAll.mockImplementation((...args: unknown[]) =>
        (args[7] as { status?: string }).status === what
          ? Promise.reject(new Error("down"))
          : Promise.resolve({ results: [] })
      );
    const cases = {
      upcoming: () => failing("upcoming"),
      completed: () => failing("completed"),
      registrations: () => getMyRegistration.mockRejectedValue(new Error("down")),
      tournaments: () => getActive.mockRejectedValue(new Error("down"))
    };
    for (const [name, fail] of Object.entries(cases)) {
      getAll.mockResolvedValue({ results: [] });
      getMyRegistration.mockResolvedValue(null);
      getActive.mockResolvedValue({ results: [WAITING] });
      fail();
      await mount();
      expect(title(), name).toBe(en.nav.app.mine);
      act(() => root.unmount());
      root = createRoot(container);
    }
  });

  it("does not say there is nowhere to sign up while the mixes did not load", async () => {
    getActive.mockResolvedValue({ results: [PLAYING] });
    listMixes.mockRejectedValue(new Error("down"));
    await mount();
    expect(container.textContent).not.toContain(NEW.none);
    expect(container.textContent).toContain(en.mixes.stage.errorTitle);
  });
});

it("keeps today's panel for somebody whose matches are all over", async () => {
  getMyRegistration.mockResolvedValue(null);
  getAll.mockImplementation((...args: unknown[]) =>
    Promise.resolve({
      results: (args[7] as { status?: string }).status === "upcoming" ? [] : [encounter(501, "Beta")]
    })
  );
  await mount();
  expect(firstCell()?.textContent).toBe(en.nav.app.noNext);
  expect(container.querySelector("h2")?.textContent).toBe(en.nav.app.mine);
  expect(preferences).not.toHaveBeenCalled();
});
