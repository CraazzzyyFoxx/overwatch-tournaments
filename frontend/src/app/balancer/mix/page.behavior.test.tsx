// @vitest-environment happy-dom
//
// The mix directory is a directory surface: it shows every game under `?discipline=all` and one game under a
// concrete choice, and the open mixes, the history, the scoreboard and the creation form all follow that one resolved
// choice. Pinned here: the requested game reaches every list read (and is part of its key, so a game's rows never
// serve another's), an invalid choice makes no read at all, creating a mix names its game, a mix nobody closed is
// history and not "now", and `?view=rating` is the full scoreboard alone.
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { navigation } from "@/test/url-navigation";
import { disciplineServiceMock } from "@/test/discipline-metadata";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import {
  customGameKeys,
  type CustomGameListItem,
  type MixListFilter,
  type MixListPage,
  type MixMemberStats
} from "@/services/custom-game.service";
import { OPEN_MIXES } from "@/lib/balancer/open-mixes";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mocks = vi.hoisted(() => ({ list: vi.fn(), stats: vi.fn(), create: vi.fn(), close: vi.fn() }));

vi.mock("next/navigation", async () => (await import("@/test/url-navigation")).nextNavigationMock);
vi.mock("@/services/discipline.service", () => disciplineServiceMock);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canAccessPermission: () => true, isSuperuser: false })
}));
vi.mock("@/hooks/useCatalogEntities", () => ({ useCatalogEntities: () => ({ data: [], isPending: false }) }));
vi.mock("@/services/custom-game.service", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    customGameService: {
      ...mocks,
      getById: async () => ({ lobbies: [], players: [], roster_shape: null }),
      getMySeat: async () => ({ seat: null, policy: { can_join: false, join_blocker: "signup_closed" } })
    }
  };
});

import BalancerPickupListPage from "./page";

function mix(id: number, discipline: string, name: string): CustomGameListItem {
  return {
    id,
    workspace_id: 1,
    discipline,
    host_user_id: 9,
    co_hosts: [],
    host_display_name: "Host",
    name,
    status: "draft",
    settings: { points_per_win: 0, rating_mode: "points", team_names: {}, workspace_discord_channel_id: null },
    created_at: new Date(Date.now() - 3_600_000).toISOString(),
    lobby_count: 1,
    lobbies: [
      { lobby_index: 0, selected_variant_index: 0, next_map_id: null, balanced_at: null, live_encounter_id: null }
    ],
    self_signup: "closed",
    self_role_edit: false,
    roster_shape: null,
    matches_count: 0,
    last_match_at: null,
    players_count: 0,
    roster_count: 4,
    maps: [],
    maps_count: 0
  } as unknown as CustomGameListItem;
}

const OW_MIX = mix(1, "overwatch", "Overwatch night");
const LOL_MIX = mix(2, "lol", "Rift night");

const mounts: { root: Root; container: HTMLDivElement }[] = [];

async function mountPage(url: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  navigation.reset(url);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounts.push({ root, container });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <BalancerPickupListPage />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
  return container;
}

async function settle() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

beforeEach(() => {
  mocks.list
    .mockReset()
    .mockImplementation(async (_workspaceId: number, discipline: string | null, filter: MixListFilter) => ({
      items: [OW_MIX, LOL_MIX].filter(
        (game) =>
          (discipline === null || game.discipline === discipline) &&
          (filter.status === "open") === (game.status === "draft" || game.status === "balanced")
      ),
      next_before_id: null
    }));
  mocks.stats.mockReset().mockResolvedValue({ since: null, members: [], mixes: 0, matches: 0 });
  mocks.create.mockReset().mockResolvedValue(LOL_MIX);
  useWorkspaceStore.setState({
    currentWorkspaceId: 1,
    workspaces: [{ id: 1, name: "OWT", disciplines_enabled: ["overwatch", "lol"] }] as never,
    statsScope: "workspace",
    hostLockedWorkspaceId: null,
    gameScope: "all",
    lastGame: null,
    isLoading: false
  });
  useAuthProfileStore.setState({ status: "anonymous", user: undefined });
});

afterEach(() => {
  for (const { root, container } of mounts.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  document.body.innerHTML = "";
});

/** Every mix on the page, wherever it stands: the stage, the other open ones, the history. */
const mixes = (container: ParentNode) =>
  [...new Set([...container.querySelectorAll('a[href^="/balancer/mix/"]')].map((link) => link.closest("li, article")))]
    .map((block) => block?.textContent ?? "")
    .join("|");
const lists = () => mocks.list.mock.calls.map((call) => [call[0], call[1], call[2].status]);

describe("mix directory browsing game", () => {
  it("lists every game under all games and marks each row's game", async () => {
    const container = await mountPage("/balancer/mix?discipline=all");

    expect(lists()).toEqual([
      [1, null, "open"],
      [1, null, "history"]
    ]);
    expect(mocks.stats.mock.calls.map((call) => call[2])).toEqual([undefined]);
    expect(mixes(container)).toContain("Overwatch night");
    expect(mixes(container)).toContain("Rift night");
    expect(mixes(container)).toContain("League of Legends");
  });

  it("narrows the list and the scoreboard to the chosen game", async () => {
    const container = await mountPage("/balancer/mix?discipline=lol");

    expect(lists()).toEqual([
      [1, "lol", "open"],
      [1, "lol", "history"]
    ]);
    expect(mocks.stats.mock.calls.map((call) => call[2])).toEqual(["lol"]);
    expect(mixes(container)).toContain("Rift night");
    expect(mixes(container)).not.toContain("Overwatch night");
  });

  it("never shows the previous game's rows for the next one", async () => {
    const pending = Promise.withResolvers<MixListPage>();
    const container = await mountPage("/balancer/mix?discipline=overwatch");
    expect(mixes(container)).toContain("Overwatch night");

    mocks.list.mockImplementationOnce(() => pending.promise);
    await act(async () => navigation.push("/balancer/mix?discipline=lol"));
    await settle();

    // The LoL read is still in flight: the OW rows must not stand in for it.
    expect(mixes(container)).not.toContain("Overwatch night");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Loading");

    await act(async () => pending.resolve({ items: [LOL_MIX], next_before_id: null }));
    await settle();
    expect(mixes(container)).toContain("Rift night");
  });

  it("makes no read for an invalid game and names it", async () => {
    const container = await mountPage("/balancer/mix?discipline=chess");

    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.stats).not.toHaveBeenCalled();
    expect(container.textContent).toContain("chess");
    expect(mixes(container)).toBe("");
  });

  it("creates a mix for the directory's game", async () => {
    const container = await mountPage("/balancer/mix?discipline=lol");

    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Create mix"))?.click();
    });
    await settle();
    const form = document.body.querySelector("form");
    expect(form).not.toBeNull();
    expect(document.body.querySelector("#pickup-discipline")?.textContent).toBe("League of Legends");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();

    expect(mocks.create).toHaveBeenCalledWith(1, "lol", expect.any(String), null, null);
  });

  it("keeps the create dialog until the server answers, so a refusal is read", async () => {
    const answer = Promise.withResolvers<never>();
    mocks.create.mockReturnValue(answer.promise);
    const container = await mountPage("/balancer/mix?discipline=lol");
    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Create mix"))?.click();
    });
    await settle();
    await act(async () => {
      document.body.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await act(async () => answer.reject(new Error("Three mixes are open already")));
    await settle();

    expect(document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      "Three mixes are open already"
    );
  });

  it("narrows to the saved game scope without writing the URL, and marks no row", async () => {
    useWorkspaceStore.setState({ gameScope: "lol" });
    const container = await mountPage("/balancer/mix");

    expect(lists()).toEqual([
      [1, "lol", "open"],
      [1, "lol", "history"]
    ]);
    expect(navigation.replaces).toEqual([]);
    expect(mixes(container)).toContain("Rift night");
    expect(mixes(container)).not.toContain("League of Legends");
  });

  it("does not call a mix its host never closed current, and lets the host close it", async () => {
    const left = {
      ...mix(3, "lol", "Left open"),
      host_user_id: 9,
      created_at: new Date(Date.now() - 60 * 86_400_000).toISOString()
    };
    mocks.list.mockImplementation(async (_workspaceId: number, _discipline: string | null, filter: MixListFilter) => ({
      items: filter.status === "open" ? [left] : [],
      next_before_id: null
    }));
    mocks.close.mockReset().mockResolvedValue({ ...left, status: "completed" });
    useAuthProfileStore.setState({
      status: "authenticated",
      user: { id: 9, username: "host", workspaces: [], linkedPlayers: [] } as never
    });
    const container = await mountPage("/balancer/mix?discipline=lol");

    // The stage is gone; the row says why the mix is in the history.
    expect(container.querySelector("article")).toBeNull();
    expect(mixes(container)).toContain("never closed");
    const press = async (scope: ParentNode, label: string) => {
      await act(async () => {
        [...scope.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)?.click();
      });
      await settle();
    };
    await press(container, "Close");
    await press(document.body, "Yes, close it");
    expect(mocks.close).toHaveBeenCalledWith(1, 3);
  });

  it("moves a mix into the history once its host closes it, with nobody telling the page", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const container = await mountPage("/balancer/mix?discipline=lol", client);
    expect(container.querySelector("article")?.textContent).toContain("Rift night");

    const closed = { ...LOL_MIX, status: "completed", matches_count: 2, last_match_at: new Date().toISOString() };
    mocks.list.mockImplementation(async (_workspaceId: number, _discipline: string | null, filter: MixListFilter) => ({
      items: filter.status === "open" ? [] : [closed],
      next_before_id: null
    }));
    mocks.stats.mockClear();
    // What the minute's poll does: only the open list is asked for.
    await act(async () => client.refetchQueries({ queryKey: customGameKeys.list(1, "lol", OPEN_MIXES), exact: true }));
    await settle();

    expect(container.querySelector('li a[href="/balancer/mix/2"]')?.closest("li")?.textContent).toContain("matches");
    expect(container.querySelector("article")?.textContent).toContain("The last mix was");
    expect(mocks.stats).toHaveBeenCalled();
  });

  it("shows the full scoreboard alone under ?view=rating, one step from the mixes", async () => {
    const aria: MixMemberStats = {
      workspace_member_id: 3,
      display_name: "Aria",
      display: { name: "Aria", tag: null, canonical: null, snapshot: null },
      identity: null,
      games: 9,
      wins: 6,
      losses: 3,
      draws: 0,
      win_rate: 6 / 9,
      streak: 2,
      last_played_at: null,
      player_id: 30,
      form: [],
      by_role: null
    };
    mocks.stats.mockResolvedValue({ since: null, members: [aria], mixes: 2, matches: 9 });
    const container = await mountPage("/balancer/mix?view=rating&discipline=lol");

    expect(container.querySelector("h1")?.textContent).toBe("Leaderboard");
    expect(container.querySelector('a[href="/balancer/mix?discipline=lol"]')?.textContent).toBe("Mixes");
    expect(mocks.list).not.toHaveBeenCalled();
    expect([...container.querySelectorAll("tbody tr")].map((row) => row.textContent)).toEqual([
      expect.stringContaining("Aria")
    ]);
    expect(container.querySelector('input[placeholder="Mix or host"]')).toBeNull();
  });
});

describe("the full scoreboard left open", () => {
  afterEach(() => {
    vi.useRealTimers();
    focusManager.setFocused(undefined);
  });

  it("is read again every two minutes, in a visible tab only", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await mountPage("/balancer/mix?view=rating&discipline=lol");
    const wait = async (ms: number) => {
      await act(async () => vi.advanceTimersByTime(ms));
      await settle();
    };
    expect(mocks.stats).toHaveBeenCalledTimes(1);

    await wait(119_000);
    expect(mocks.stats).toHaveBeenCalledTimes(1);
    await wait(1_000);
    expect(mocks.stats).toHaveBeenCalledTimes(2);

    focusManager.setFocused(false);
    await wait(240_000);
    expect(mocks.stats).toHaveBeenCalledTimes(2);
  });
});

describe("mix directory under all communities", () => {
  it("reads the listed and the viewer's own communities, not every one a superuser can administer", async () => {
    const listed = { id: 1, name: "Listed", disciplines_enabled: ["overwatch"], is_hidden: false, verification_status: "verified" };
    const mine = { id: 2, name: "Mine", disciplines_enabled: ["overwatch"], is_hidden: true, verification_status: "unverified" };
    // Hidden or unverified and not a member: reachable only through superuser powers.
    const unlisted = Array.from({ length: 200 }, (_, index) => ({
      id: 100 + index,
      name: `Unlisted ${index}`,
      disciplines_enabled: ["overwatch"],
      is_hidden: index % 2 === 0,
      verification_status: index % 2 === 0 ? "verified" : "unverified"
    }));
    useWorkspaceStore.setState({ statsScope: "all", workspaces: [listed, mine, ...unlisted] as never });
    useAuthProfileStore.setState({
      status: "authenticated",
      user: {
        username: "root",
        roles: [],
        permissions: [],
        denies: [],
        isSuperuser: true,
        workspaces: [{ workspace_id: 2, slug: "mine", roles: ["owner"], permissions: [] }],
        linkedPlayers: []
      }
    });
    mocks.list.mockResolvedValue({ items: [], next_before_id: null });

    await mountPage("/balancer/mix?discipline=all");

    // One open read, one history page and one scoreboard per community: O(listed + own), not O(every workspace).
    expect(lists()).toEqual([
      [1, null, "open"],
      [2, null, "open"],
      [1, null, "history"],
      [2, null, "history"]
    ]);
    expect(mocks.stats.mock.calls.map((call) => call[0])).toEqual([1, 2]);
  });

  it("asks for a game's scoreboard only from communities that run it", async () => {
    const owOnly = { id: 1, name: "OW only", disciplines_enabled: ["overwatch"], is_hidden: false, verification_status: "verified" };
    const both = { id: 2, name: "Both", disciplines_enabled: ["overwatch", "lol"], is_hidden: false, verification_status: "verified" };
    useWorkspaceStore.setState({ statsScope: "all", workspaces: [owOnly, both] as never });
    mocks.stats.mockImplementation(async (workspaceId: number) => {
      if (workspaceId === 1) throw new Error("discipline_not_enabled");
      return { since: null, members: [], mixes: 0, matches: 0 };
    });

    const container = await mountPage("/balancer/mix?discipline=lol");

    expect(new Set(mocks.stats.mock.calls.map((call) => call[0]))).toEqual(new Set([2]));
    expect(container.textContent).not.toContain("Unable to");
  });
});
