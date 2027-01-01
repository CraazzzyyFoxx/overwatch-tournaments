// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { CustomGame, CustomGameListItem, MixSelfState } from "@/services/custom-game.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const service = vi.hoisted(() => ({ getById: vi.fn(), getMySeat: vi.fn(), joinMix: vi.fn() }));

vi.mock("next/navigation", async () => (await import("@/test/url-navigation")).nextNavigationMock);
vi.mock("@/hooks/useCatalogEntities", () => ({
  useCatalogEntities: () => ({
    data: [{ id: 3, name: "Midtown", image_path: "/maps/midtown.jpg", parent: null }],
    isPending: false
  })
}));
vi.mock("@/services/custom-game.service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  customGameService: service
}));

import { MixStage } from "./MixStage";

const lobby = (index: number, overrides: object = {}) => ({
  lobby_index: index,
  next_map_id: null,
  balanced_at: null,
  live_encounter_id: null,
  matches_count: 0,
  ...overrides
});

function mix(overrides: Partial<CustomGameListItem> = {}): CustomGameListItem {
  return {
    id: 5,
    workspace_id: 7,
    discipline: "deadlock",
    host_user_id: 9,
    host_display_name: "Rasetsu#1234",
    name: "Friday night",
    status: "draft",
    created_at: new Date(Date.now() - 40 * 60_000).toISOString(),
    last_match_at: null,
    lobby_count: 1,
    lobbies: [lobby(0)],
    self_signup: "pool",
    matches_count: 0,
    players_count: 0,
    roster_count: 4,
    maps: [],
    maps_count: 0,
    ...overrides
  } as unknown as CustomGameListItem;
}

/** The mix's own read: `seated` players in lobby A, `waiting` without a seat. */
const detail = (game: CustomGameListItem, states: string[], seated: number, waiting: number) =>
  ({
    ...game,
    lobbies: game.lobbies.map((row, index) => ({ ...row, state: states[index] })),
    roster_shape: { team_size: 5 },
    players: Array.from({ length: seated + waiting }, (_, index) => ({
      id: index,
      participation: "pool",
      away: false,
      current_lobby: index < seated ? 0 : null
    }))
  }) as unknown as CustomGame;

const mine = (seat: object | null, blocker: string | null): MixSelfState =>
  ({
    custom_game_id: 5,
    lobby_count: 1,
    seat,
    policy: { can_join: blocker === null, join_blocker: blocker }
  }) as unknown as MixSelfState;
const SEAT = { participation: "pool", current_lobby: null };

const NO_DAYS = { counts: [0, 0, 0, 0, 0, 0, 0], usual: null, evening: false };
const mounts: { root: Root; container: HTMLDivElement }[] = [];

async function settle() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function mount(props: Partial<Parameters<typeof MixStage>[0]>, timeZone = "UTC") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounts.push({ root, container });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone={timeZone}>
          <MixStage
            games={[]}
            last={null}
            days={NO_DAYS}
            hosts={[]}
            loading={false}
            error={null}
            onRetry={vi.fn()}
            {...props}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
  return container;
}

const button = (container: ParentNode, label: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
async function press(node: Element | null | undefined) {
  if (!node) throw new Error("Expected a button");
  await act(async () => {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  const game = mix();
  service.getById.mockReset().mockResolvedValue(detail(game, ["idle"], 0, 4));
  service.getMySeat.mockReset().mockResolvedValue(mine(null, null));
  service.joinMix.mockReset().mockResolvedValue(mine(SEAT, "already_joined"));
  useAuthProfileStore.setState({ status: "authenticated", user: { username: "fox", workspaces: [], linkedPlayers: [] } as never });
  useAuthModalStore.setState({ isOpen: false });
  useAccountSettingsModalStore.setState({ isOpen: false });
});

afterEach(() => {
  for (const { root, container } of mounts.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

describe("signing up from the stage", () => {
  it("signs a player up and says so", async () => {
    const container = await mount({ games: [mix()] });

    expect(container.querySelector("h2")?.textContent).toBe("Friday night");
    expect(container.textContent).toContain("hosted by Rasetsu");
    await press(button(container, "Join this mix"));

    expect(service.joinMix).toHaveBeenCalledWith(7, 5);
    expect(container.textContent).toContain("You are signed up");
    expect(button(container, "Join this mix")).toBeUndefined();
  });

  it("sends a guest to sign in and asks nothing about them", async () => {
    useAuthProfileStore.setState({ status: "anonymous", user: undefined });
    const container = await mount({ games: [mix()] });

    await press(button(container, "Join this mix"));
    expect(useAuthModalStore.getState().isOpen).toBe(true);
    expect(service.joinMix).not.toHaveBeenCalled();
    expect(service.getMySeat).not.toHaveBeenCalled();
  });

  it("forgets the seat of whoever signed out", async () => {
    service.getMySeat.mockResolvedValue(mine(SEAT, "already_joined"));
    const container = await mount({ games: [mix()] });
    expect(container.textContent).toContain("You are signed up");

    await act(async () => useAuthProfileStore.setState({ status: "anonymous", user: undefined }));
    expect(container.textContent).not.toContain("You are signed up");
    expect(button(container, "Join this mix")).toBeDefined();
  });

  it("shows the next account nothing of the last one's seat while its own is on the way", async () => {
    const account = (id: number) =>
      act(async () =>
        useAuthProfileStore.setState({ status: "authenticated", user: { id, workspaces: [], linkedPlayers: [] } as never })
      );
    await account(1);
    service.getMySeat.mockResolvedValue(mine(SEAT, "already_joined"));
    const container = await mount({ games: [mix()] });
    expect(container.textContent).toContain("You are signed up");

    await act(async () => useAuthProfileStore.setState({ status: "anonymous", user: undefined }));
    service.getMySeat.mockReturnValue(new Promise(() => {}));
    await account(2);
    await settle();
    expect(container.textContent).not.toContain("You are signed up");
  });

  it("still lets a player join when the read about them fails", async () => {
    service.getMySeat.mockRejectedValue(new Error("503"));
    const container = await mount({ games: [mix()] });
    await press(button(container, "Join this mix"));
    expect(service.joinMix).toHaveBeenCalledWith(7, 5);
    expect(container.textContent).toContain("You are signed up");
  });

  it("names the account that is missing and opens where to link it", async () => {
    service.getMySeat.mockResolvedValue(mine(null, "discord_not_linked"));
    const container = await mount({ games: [mix()] });

    expect(button(container, "Join this mix")).toBeUndefined();
    expect(container.textContent).toContain("Link your Discord account to join.");
    await press(button(container, "Open account settings"));
    expect(useAccountSettingsModalStore.getState().isOpen).toBe(true);
  });

  it("offers no signup where the host keeps it closed, only the mix itself", async () => {
    service.getMySeat.mockResolvedValue(mine(null, "signup_closed"));
    const container = await mount({ games: [mix({ self_signup: "closed" })] });

    expect(button(container, "Join this mix")).toBeUndefined();
    expect(container.textContent).not.toContain("The host has not opened signup.");
    expect([...container.querySelectorAll('a[href="/balancer/mix/5"]')].map((link) => link.textContent)).toEqual([
      "Friday night",
      "Watch"
    ]);
  });
});

describe("a scheduled mix", () => {
  const scheduled = mix({ starts_at: "2027-01-02T16:00:00Z" });

  it.each([
    ["Europe/Moscow", /scheduled for Sat, January 2 at 07:00\sPM/],
    ["America/New_York", /scheduled for Sat, January 2 at 11:00\sAM/]
  ])("says when it starts in the reader's own hour, in %s", async (timeZone, copy) => {
    const container = await mount(
      { games: [scheduled], last: mix({ id: 4 }), days: { counts: [0, 0, 0, 0, 9, 0, 0], usual: 4, evening: true } },
      timeZone
    );

    expect(container.textContent).toMatch(copy);
    expect(container.textContent).not.toContain("created");
    expect(container.textContent).not.toContain("Usually on");
  });

  it("says it on the card of another open mix too", async () => {
    const container = await mount({ games: [mix(), { ...scheduled, id: 6 }] });
    expect(container.querySelector('a[href="/balancer/mix/6"]')?.textContent).toMatch(/scheduled for Sat, January 2/);
    expect(container.querySelector("h2")?.parentElement?.textContent).toContain("created");
  });
});

describe("the lobbies on the stage", () => {
  it("says which match each is on, its map, and how many it still needs", async () => {
    const game = mix({
      lobby_count: 2,
      matches_count: 2,
      lobbies: [lobby(0, { live_encounter_id: 40, matches_count: 2, next_map_id: 3 }), lobby(1)] as never
    });
    service.getById.mockResolvedValue(detail(game, ["live", "idle"], 10, 4));
    const container = await mount({ games: [game] });

    const [first, second] = [...container.querySelectorAll("li")].filter((row) => /^[AB]/.test(row.textContent ?? ""));
    expect(first.textContent).toContain("Match 3 is on");
    expect(first.textContent).toContain("Midtown");
    expect(first.textContent).toContain("Seats taken: 10 of 10");
    expect(second.textContent).toContain("Gathering players");
    expect(second.textContent).toContain("6 more players needed");
  });

  it("keeps the other open mixes one press away", async () => {
    const container = await mount({ games: [mix(), mix({ id: 6, name: "Warm-up", self_signup: "closed" })] });
    const other = container.querySelector('a[href="/balancer/mix/6"]');
    expect(other?.textContent).toContain("Warm-up");
    expect(container.querySelectorAll("h2")).toHaveLength(1);
  });
});

describe("nothing on", () => {
  const last = mix({
    id: 4,
    status: "completed",
    self_signup: "closed",
    last_match_at: "2026-12-04T19:30:00Z",
    matches_count: 7,
    players_count: 20,
    maps: ["Ilios", "Runasapi", "Oasis"].map((name) => ({ name, image_path: null })),
    maps_count: 5
  });

  it("shows the last mix and the day the next one is likely, with the communities that run them", async () => {
    const container = await mount({
      last,
      days: { counts: [0, 1, 3, 1, 12, 7, 4], usual: 4, evening: true },
      hosts: [{ id: 7, name: "Txao", slug: "txao", icon_url: "" }]
    });

    expect(container.textContent).toContain("The last mix was on December 4");
    expect(container.textContent).toContain("20 players");
    expect(container.textContent).toContain("Ilios, Runasapi and 3 more");
    expect(container.textContent).toContain("Usually on Friday evening");
    expect(container.querySelector('a[href="/workspace/txao"]')?.textContent).toContain("Txao");
    expect(button(container, "Join this mix")).toBeUndefined();
  });

  it("claims no day when none stands out, and shows nothing at all before the first mix", async () => {
    const container = await mount({ last });
    expect(container.textContent).toContain("Signup will show up on this page.");
    expect(container.textContent).not.toContain("Usually");

    expect((await mount({})).textContent).toBe("");
  });
});
