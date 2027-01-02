// @vitest-environment happy-dom
//
// The mix page's own decisions, over panels that render as stubs keeping their props:
//  1. who counts as seated, which is who the people card leaves out;
//  2. what the people card's main button does, by lobby count and how the mix forms its teams;
//  3. which lobby the rotation hints speak about: the first with no match on;
//  4. who gets Join, who gets the sign-in and who gets neither;
//  5. one modal at a time: settings from the header or a lobby's voice menu, the access dialog in their place;
//  6. a lobby's write is busy on its own card only; the history card waits for a match;
//  7. whose sheet offers the captain's crown;
//  8. a host's Draft goes to the lobby's room, and a seated player is taken there; no chat is docked here;
//  9. a finished mix opens with its results: whose own total they carry, who may repeat it and who posts it.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type * as CustomGameModule from "@/services/custom-game.service";
import { customGameKeys } from "@/services/custom-game.service";
import type { CustomGame, CustomGameLobby, CustomGamePlayer, MixSelfState } from "@/services/custom-game.service";
import { useAuthProfileStore, type AuthProfile } from "@/stores/auth-profile.store";
import { useRealtimeStore } from "@/stores/realtime.store";
import { useWorkspaceStore } from "@/stores/workspace.store";

import { PickupMixScreen } from "./PickupMixScreen";
import type * as PickupMixModule from "./usePickupMix";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type Props = Record<string, unknown>;
type Write = { mutate: ReturnType<typeof vi.fn>; mutateAsync: ReturnType<typeof vi.fn>; isPending: boolean; variables?: unknown };

const HOST_ID = 9;

const shown = vi.hoisted(() => ({
  game: null as CustomGame | null,
  seat: undefined as MixSelfState | undefined,
  matches: [] as unknown[],
  /** The mix the seat transition still holds on screen; `null` shows the fresh one. */
  held: null as CustomGame | null,
  /** Runs the real `usePickupMix`, for what only its own state can show. */
  realHook: false,
  /** The viewer holds `custom_game.create` here. */
  creates: false,
}));
const create = vi.hoisted(() => vi.fn());
const stats = vi.hoisted(() => vi.fn(async () => ({ members: [] })));
/** The last props of every stubbed panel, by its name; a per-lobby one carries its lobby's index. */
const captured = vi.hoisted(() => new Map<string, Props>());
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const signIn = vi.hoisted(() => vi.fn());
const setActiveLobby = vi.hoisted(() => vi.fn());
const getEnvelope = vi.fn();

/** The hook's mutations, made on first use. */
const writes = new Map<string, Write>();
function write(name: string): Write {
  const known = writes.get(name);
  if (known) return known;
  const made: Write = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
  writes.set(name, made);
  return made;
}

vi.mock("next/navigation", () => ({
  useParams: () => ({ gameId: "3" }),
  useRouter: () => router,
}));
vi.mock("next/dynamic", async () => {
  const { lazy, Suspense } = await import("react");
  return {
    default: (load: () => Promise<ComponentType<Props>>) => {
      const Loaded = lazy(async () => ({ default: await load() }));
      return function Dynamic(props: Props) {
        return (
          <Suspense fallback={null}>
            <Loaded {...props} />
          </Suspense>
        );
      };
    },
  };
});
vi.mock("@/services/custom-game.service", async (importOriginal) => {
  const actual = await importOriginal<typeof CustomGameModule>();
  return {
    ...actual,
    customGameService: {
      ...actual.customGameService,
      getById: async () => shown.game,
      create,
      stats,
      list: async () => ({ items: [], next_before_id: null }),
      listMatches: async () => [],
      rotation: async () => [],
      voiceOptions: async () => ({ general: [], team: [] }),
    },
  };
});
vi.mock("@/app/balancer/mix/_hooks/useSeatTransition", () => ({
  useSeatTransition: (fresh: CustomGame) => shown.held ?? fresh,
}));
// Every query and write the screen reads off the hook.
vi.mock("@/app/balancer/mix/usePickupMix", async (importOriginal) => {
  const actual = await importOriginal<typeof PickupMixModule>();
  const stub = () => {
    const query = (data: unknown) => ({ data, isLoading: false, isError: false, refetch: vi.fn() });
    const reads: Record<string, unknown> = {
      selectedGameId: 3,
      activeLobby: 0,
      setActiveLobby,
      gamesQuery: query([]),
      gameQuery: query(shown.game),
      matchesQuery: query(shown.matches),
      rotationQuery: query([]),
      mySeatQuery: query(shown.seat),
      myQueuePosition: null,
      voiceOptionsQuery: query(undefined),
    };
    return new Proxy(reads, { get: (target, key: string) => (key in target ? target[key] : write(key)) });
  };
  return {
    usePickupMix: (...args: Parameters<typeof actual.usePickupMix>) =>
      shown.realHook ? actual.usePickupMix(...args) : stub(),
  };
});
vi.mock("@/app/balancer/mix/PickupTeamsPanel", () => ({
  PickupTeamsPanel: (props: Props & { lobby: CustomGameLobby; voiceMenu: ReactNode }) => {
    captured.set(`lobby${props.lobby.lobby_index}`, props);
    return <div>teams{props.voiceMenu}</div>;
  },
}));
vi.mock("@/app/balancer/mix/_components/LobbyVoiceMenu", () => ({
  LobbyVoiceMenu: (props: Props & { lobby: CustomGameLobby }) => {
    captured.set(`voice${props.lobby.lobby_index}`, props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/_components/MatchHistoryList", () => ({ MatchHistoryList: () => <div>history</div> }));
vi.mock("@/app/balancer/mix/PickupMySeatPanel", () => ({
  PickupMySeatPanel: (props: Props) => {
    captured.set("seat", props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/PickupLobbyPanel", () => ({
  PickupLobbyPanel: (props: Props) => {
    captured.set("people", props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/_components/EveningSummary", () => ({
  EveningSummary: (props: Props) => {
    captured.set("evening", props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/PickupCreateMixDialog", () => ({
  PickupCreateMixDialog: (props: Props) => {
    captured.set("repeat", props);
    return null;
  },
}));
vi.mock("@/hooks/useGameDescriptors", () => ({ useGameDescriptors: () => new Map() }));
vi.mock("@/app/balancer/mix/PickupMixHeader", () => ({
  PickupMixHeader: (props: Props) => {
    captured.set("header", props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/PickupMixSettings", () => ({
  PickupMixSettings: (props: Props) => {
    captured.set("settings", props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/PickupAccessDialog", () => ({
  PickupAccessDialog: (props: Props) => {
    captured.set("access", props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/PickupPlayerSheet", () => ({
  PickupPlayerSheet: (props: Props) => {
    captured.set("sheet", props);
    return null;
  },
}));
vi.mock("@/app/balancer/mix/PickupAddPlayersDialog", () => ({ PickupAddPlayersDialog: () => null }));
vi.mock("@/app/balancer/mix/PickupVoiceSettings", () => ({ PickupVoiceSettings: () => null }));
vi.mock("@/components/site/SiteSidebar", () => ({ useSignIn: () => signIn }));
vi.mock("@/hooks/useCatalogEntities", () => ({ useCatalogEntities: () => ({ data: [] }) }));
vi.mock("@/hooks/useDisciplineMetadata", () => ({ useDisciplineMetadata: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentWorkspace", () => ({ useDivisionGrid: () => ({ tiers: [] }) }));
vi.mock("@/hooks/useEntityWorkspace", () => ({ useEntityWorkspace: () => {} }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canAccessPermission: () => shown.creates, isSuperuser: false, isWorkspaceAdmin: () => false }),
}));
vi.mock("@/services/roomChat.service", () => ({
  default: { getEnvelope: (...args: unknown[]) => getEnvelope(...args), postMessage: vi.fn() },
}));
vi.mock("@/hooks/useRealtimeTopic", () => ({ useRealtimeTopic: vi.fn() }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { error: vi.fn(), apiError: vi.fn(), success: vi.fn() } }));

function lobby(overrides: Partial<CustomGameLobby> = {}): CustomGameLobby {
  return {
    lobby_index: 0,
    balance_result: null,
    selected_variant_index: 0,
    next_map_id: null,
    lobby_code: null,
    balanced_at: null,
    team1_voice_channel_id: null,
    team2_voice_channel_id: null,
    live_encounter_id: null,
    state: "ready",
    lineup_recorded: true,
    matches_count: 0,
    ...overrides,
  };
}

function game(lobbies: CustomGameLobby[], overrides: Partial<CustomGame> = {}): CustomGame {
  return {
    id: 3,
    workspace_id: 7,
    discipline: "overwatch",
    host_user_id: HOST_ID,
    co_hosts: [],
    host_display_name: null,
    name: "Thursday scrim",
    status: "balanced",
    settings: { points_per_win: 0, rating_mode: "points", team_names: {}, workspace_discord_channel_id: null },
    created_at: null,
    lobby_count: lobbies.length,
    lobbies,
    roster_shape: null,
    matches_count: 0,
    last_match_at: null,
    self_signup: "closed",
    self_role_edit: false,
    general_voice_channel_id: null,
    hero_ban_preset: "hero_bo1_simple",
    hero_fearless: false,
    hero_ban_seconds: null,
    hero_pick_seconds: null,
    hero_free_order: false,
    hero_captains_only: false,
    team_formation: "balance",
    draft_pick_seconds: 60,
    players: [],
    ...overrides,
  };
}

function player(memberId: number, overrides: Partial<CustomGamePlayer> = {}): CustomGamePlayer {
  return {
    id: memberId,
    workspace_member_id: memberId,
    player_id: null,
    display_name: null,
    display: { name: `Player ${memberId}`, tag: null, canonical: null, snapshot: null },
    identity: null,
    sort_order: memberId,
    participation: "pool",
    role_selection_mode: "all_ranked",
    is_flex: false,
    away: false,
    current_lobby: null,
    roles: null,
    ranks: {},
    rank_sources: {},
    author_ranks: {},
    ...overrides,
  };
}

/** A balance document whose options each seat one team, its first member the captain. */
function teams(...options: number[][]) {
  return {
    players: Object.fromEntries(options.flat().map((id) => [id, { name: `Player ${id}` }])),
    variants: options.map((ids) => ({ teams: [{ captain_member_id: ids[0], roster: { damage: ids.map(String) } }] })),
  };
}

/** A signed-in player seated in `lobbyIndex`, writing nothing. */
function seated(lobbyIndex: number): MixSelfState {
  return {
    custom_game_id: 3,
    name: "Thursday scrim",
    status: "balanced",
    self_signup: "closed",
    self_role_edit: false,
    lobby_count: 2,
    seat: {
      participation: "pool",
      roles: null,
      is_flex: false,
      ranks: {},
      current_lobby: lobbyIndex,
      workspace_member_id: 5,
      away: false,
      voice_url: null,
    },
    unranked_roles: [],
    policy: {
      can_join: false,
      can_leave: true,
      can_edit_roles: false,
      can_set_away: true,
      join_blocker: "already_joined",
      edit_blocker: null,
      away_blocker: null,
    },
  };
}

/** The same player with no seat, and whether the policy lets them take one. */
function unseated(canJoin: boolean): MixSelfState {
  const state = seated(0);
  return { ...state, self_signup: "pool", seat: null, policy: { ...state.policy, can_join: canJoin } };
}

const ON_FLOOR = { state: "pregame", live_encounter_id: 50, live_started_at: "2026-10-22T20:00:00Z" } as const;

let container: HTMLDivElement;
let root: Root;

function signedInAs(id: number) {
  useAuthProfileStore.setState({ status: "authenticated", user: { id } as AuthProfile });
}

/** What the named panel was last given. */
function props<T = Props>(name: string): T {
  const found = captured.get(name);
  if (!found) throw new Error(`"${name}" was not rendered`);
  return found as T;
}

/** Calls a callback the page handed to a panel. */
function fire(name: string, callback: string, ...args: unknown[]) {
  act(() => (props(name)[callback] as (...values: unknown[]) => void)(...args));
}

beforeEach(() => {
  getEnvelope.mockReset();
  router.push.mockReset();
  router.replace.mockReset();
  signIn.mockReset();
  setActiveLobby.mockReset();
  writes.clear();
  window.sessionStorage.clear();
  shown.seat = undefined;
  shown.matches = [];
  shown.held = null;
  shown.realHook = false;
  shown.creates = false;
  create.mockReset();
  useWorkspaceStore.setState({ workspaces: [] });
  captured.clear();
  signedInAs(HOST_ID);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(
  current: CustomGame,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  shown.game = current;
  // A second render in one test reads its own props, never the first one's.
  captured.clear();
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <PickupMixScreen />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

type Forming = { kind: string; pending: boolean; onForm: () => void };

describe("the people card", () => {
  it("leaves out whoever a lobby seats: by their row, or by the option on screen", async () => {
    await render(
      game([lobby(), lobby({ lobby_index: 1, balance_result: teams([2], [3]), selected_variant_index: 0 })], {
        players: [player(1, { current_lobby: 0 }), player(2), player(3), player(4)],
      }),
    );

    expect([...props<{ seated: Set<number> }>("people").seated].sort()).toEqual([1, 2]);
  });

  it("is gone once a closed mix left nobody out, and names whoever it did", async () => {
    const seated = player(1, { current_lobby: 0 });

    await render(game([lobby()], { id: 4, status: "completed", players: [seated] }));
    expect(captured.has("people")).toBe(false);

    await render(game([lobby()], { id: 4, status: "completed", players: [seated, player(2)] }));
    expect(captured.has("people")).toBe(true);
  });

  it.each([
    [1, "balance", "balance", "balance", { scope: "lobby", lobbyIndex: 0 }],
    [1, "draft", "draft", "seedDraft", 0],
    [2, "balance", "shuffle", "balance", { scope: "all" }],
    [2, "draft", "split", "splitPool", undefined],
  ] as const)("with %i lobbies and %s teams forms them by %s", async (count, formation, kind, mutation, input) => {
    await render(
      game(
        Array.from({ length: count }, (_, index) => lobby({ lobby_index: index })),
        { team_formation: formation },
      ),
    );

    const { forming } = props<{ forming: Forming }>("people");
    expect(forming.kind).toBe(kind);
    act(() => forming.onForm());
    expect(write(mutation).mutate).toHaveBeenCalledTimes(1);
    expect(write(mutation).mutate.mock.calls[0][0]).toEqual(input);
  });

  it("reads the rotation of the first lobby with no match on", async () => {
    await render(game([lobby(ON_FLOOR), lobby({ lobby_index: 1 }), lobby({ lobby_index: 2 })]));

    expect(setActiveLobby).toHaveBeenLastCalledWith(1);
  });

  // The hook drops a lobby the mix no longer has; picking it again off the held mix looped the render for good.
  it("survives the mix dropping the lobby whose rotation it reads, while the seats still fly", async () => {
    shown.realHook = true;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const before = game([lobby(ON_FLOOR), lobby({ lobby_index: 1, state: "idle" })]);
    await render(before, client);

    const after = game([lobby(ON_FLOOR)], { name: "One lobby left" });
    shown.game = after;
    shown.held = before;
    await act(async () => {
      client.setQueryData(customGameKeys.one(7, 3), after);
      // The cache tells the page in a later task.
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
    expect(props<{ game: CustomGame }>("header").game.lobby_count).toBe(2);

    // The transition lands.
    shown.held = null;
    await render(after, client);
    expect(props<{ game: CustomGame }>("header").game.name).toBe("One lobby left");
  });
});

describe("the scoreboard behind the player sheet", () => {
  const TOPIC = "workspace:7:pickup_mix";
  /** How often two minutes on the page read it again. */
  const rereads = async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await render(game([lobby()]));
    stats.mockClear();
    await act(async () => vi.advanceTimersByTime(120_000));
    return stats.mock.calls.length;
  };
  afterEach(() => {
    vi.useRealTimers();
    useRealtimeStore.setState({ connectionState: "idle", topicErrors: {} });
  });

  it("is not polled for a member, who hears of every change", async () => {
    useRealtimeStore.setState({ connectionState: "connected" });
    expect(await rereads()).toBe(0);
  });

  it.each(["auth_required", "forbidden"])("is polled for a viewer the gateway refused: %s", async (code) => {
    useRealtimeStore.setState({ connectionState: "connected", topicErrors: { [TOPIC]: { code, message: "" } } });
    expect(await rereads()).toBe(1);
  });

  it("is polled while there is no connection", async () => {
    useRealtimeStore.setState({ connectionState: "reconnecting" });
    expect(await rereads()).toBe(1);
  });
});

describe("joining from the header", () => {
  type Join = { onJoin: () => void } | null;
  const join = () => props<{ join: Join }>("header").join;

  it("signs up a player the policy lets in", async () => {
    signedInAs(5);
    shown.seat = unseated(true);
    await render(game([lobby()], { self_signup: "pool" }));

    act(() => join()?.onJoin());
    expect(write("joinMix").mutate).toHaveBeenCalledTimes(1);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("takes a guest of an open signup through the sign-in", async () => {
    useAuthProfileStore.setState({ status: "anonymous", user: undefined });
    await render(game([lobby()], { self_signup: "pool" }));

    act(() => join()?.onJoin());
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(write("joinMix").mutate).not.toHaveBeenCalled();
  });

  it("is not offered to a guest while signup is closed or the mix is over", async () => {
    useAuthProfileStore.setState({ status: "anonymous", user: undefined });
    await render(game([lobby()]));
    expect(join()).toBeNull();

    await render(game([lobby()], { id: 4, self_signup: "pool", status: "completed" }));
    expect(join()).toBeNull();
  });

  it("is not offered to a player the policy refuses, nor to one already in", async () => {
    signedInAs(5);
    shown.seat = unseated(false);
    await render(game([lobby()], { self_signup: "pool" }));
    expect(join()).toBeNull();

    shown.seat = { ...seated(0), policy: { ...seated(0).policy, can_join: true } };
    await render(game([lobby()], { self_signup: "pool" }));
    expect(join()).toBeNull();
  });
});

describe("a finished mix", () => {
  type Evening = {
    viewer: unknown;
    onRepeat: (() => void) | null;
    discord: { post: { id: number } | null; onPost: () => void } | null;
  };
  const results = { matches: 2, rank_by: "ranker", stat_codes: [], stat_matches: 0, players: [] } as const;
  const finished = (overrides: Partial<CustomGame> = {}) =>
    game([lobby()], {
      status: "completed",
      evening: { ...results, stat_codes: [], players: [] },
      co_hosts: [{ user_id: 4, display_name: null }],
      settings: { points_per_win: 0, rating_mode: "ranker", team_names: {}, workspace_discord_channel_id: "555" },
      ...overrides,
    });

  it("opens with its results, unless it recorded nothing", async () => {
    await render(finished());
    expect(captured.has("evening")).toBe(true);

    await render(finished({ id: 4, evening: null }));
    expect(captured.has("evening")).toBe(false);
  });

  it("hands the reader their own total, and a signed-out one nothing", async () => {
    signedInAs(5);
    const state = seated(0);
    shown.seat = { ...state, seat: { ...state.seat!, evening_rank_change: 37 } };
    await render(finished());
    expect(props<Evening>("evening").viewer).toEqual({ memberId: 5, rankChange: 37 });

    act(() => useAuthProfileStore.setState({ status: "anonymous", user: undefined }));
    expect(props<Evening>("evening").viewer).toBeNull();
  });

  it("lets a co-host post the results, not a player and not without a channel", async () => {
    signedInAs(4);
    await render(
      finished({
        discord_posts: [
          { id: 8, slot: "summary", kind: "mix.summary", status: "posted", url: null, error: null, created_at: "" },
          { id: 9, slot: "signup", kind: "mix.signup", status: "posted", url: null, error: null, created_at: "" },
        ],
      }),
    );
    const { discord } = props<Evening>("evening");
    expect(discord?.post?.id).toBe(8);
    act(() => discord?.onPost());
    expect(write("postSummary").mutate).toHaveBeenCalledTimes(1);

    signedInAs(5);
    await render(finished());
    expect(props<Evening>("evening").discord).toBeNull();

    signedInAs(4);
    const { settings } = finished();
    await render(finished({ id: 5, settings: { ...settings, workspace_discord_channel_id: null } }));
    expect(props<Evening>("evening").discord).toBeNull();
  });

  it("is repeated by whoever may create a mix: copied without a time, and the new one opens", async () => {
    useWorkspaceStore.setState({ workspaces: [{ id: 7, name: "Alpha", disciplines_enabled: ["overwatch"] }] as never });
    await render(finished());
    expect(props<Evening>("evening").onRepeat).toBeNull();

    shown.creates = true;
    create.mockResolvedValue({ id: 31 });
    await render(finished());
    await act(async () => props<Evening>("evening").onRepeat?.());
    type Repeat = { repeat: CustomGame; onCreate: (...values: unknown[]) => Promise<unknown> };
    const dialog = props<Repeat>("repeat");
    expect(dialog.repeat.id).toBe(3);
    await act(async () => void (await dialog.onCreate("Saturday", 3, 7, "overwatch", null)));

    expect(create).toHaveBeenCalledWith(7, "overwatch", "Saturday", 3, null);
    expect(router.push).toHaveBeenCalledWith("/balancer/mix/31");
  });
});

describe("the page's modals", () => {
  const isOpen = (name: string) => props(name).open;

  it.each([
    ["the header", "header", "onOpenSettings"],
    ["a lobby's voice menu", "voice1", "onConfigure"],
  ])("opens the settings from %s", async (_from, panel, callback) => {
    await render(game([lobby(), lobby({ lobby_index: 1 })]));
    expect(isOpen("settings")).toBe(false);

    fire(panel, callback);

    expect(isOpen("settings")).toBe(true);
  });

  it("puts the access dialog in the settings' place", async () => {
    await render(game([lobby()]));
    fire("header", "onOpenSettings");

    fire("settings", "onOpenAccess");

    expect(isOpen("settings")).toBe(false);
    expect(isOpen("access")).toBe(true);
  });
});

describe("the lobbies' cards", () => {
  const busy = (index: number) => {
    const flags = props<{ busy: Record<string, boolean> }>(`lobby${index}`).busy;
    return Object.keys(flags).filter((name) => flags[name]);
  };

  it("are each busy with their own write only", async () => {
    Object.assign(write("balance"), { isPending: true, variables: { scope: "lobby", lobbyIndex: 1 } });
    // Some writes name their lobby, some are the lobby.
    Object.assign(write("cancelMatch"), { isPending: true, variables: 0 });
    // Settled: its input stays behind.
    Object.assign(write("startMatch"), { isPending: false, variables: { lobbyIndex: 0 } });
    await render(game([lobby(), lobby({ lobby_index: 1 })]));

    expect(busy(0)).toEqual(["cancelling"]);
    expect(busy(1)).toEqual(["balancing"]);
    // One lobby rebuilding is not the whole mix being shuffled.
    expect(props<{ forming: Forming }>("people").forming.pending).toBe(false);
  });

  it("leave the shuffle of the whole mix to the people card", async () => {
    Object.assign(write("balance"), { isPending: true, variables: { scope: "all" } });
    await render(game([lobby(), lobby({ lobby_index: 1 })]));

    expect([busy(0), busy(1)]).toEqual([[], []]);
    expect(props<{ forming: Forming }>("people").forming.pending).toBe(true);
  });
});

it("shows the history card once there is a match in it", async () => {
  await render(game([lobby()]));
  expect(container.textContent).not.toContain("history");

  shown.matches = [{ id: 1, map_image_path: null }];
  await render(game([lobby()]));
  expect(container.textContent).toContain("history");
});

describe("the captain's crown in the player sheet", () => {
  const players = [player(1, { current_lobby: 0 }), player(2, { current_lobby: 0 }), player(3)];
  const seatedLobby = (overrides: Partial<CustomGameLobby> = {}) =>
    lobby({ balance_result: teams([1, 2]), ...overrides });

  it("goes to a seated player of a ready lobby, and closes their sheet", async () => {
    await render(game([seatedLobby()], { players }));
    fire("people", "onOpenPlayer", 2);
    expect(props<{ row: CustomGamePlayer | null }>("sheet").row?.workspace_member_id).toBe(2);

    fire("sheet", "onMakeCaptain");

    expect(write("setCaptain").mutate).toHaveBeenCalledWith({ lobbyIndex: 0, workspaceMemberId: 2 });
    expect(props("sheet").row).toBeNull();
  });

  it.each<[string, number, Partial<CustomGameLobby>]>([
    ["the captain", 1, {}],
    ["a player no lobby seats", 3, {}],
    ["a player whose match is on", 2, { state: "live", live_encounter_id: 50 }],
  ])("is not offered for %s", async (_who, memberId, overrides) => {
    await render(game([seatedLobby(overrides)], { players }));
    fire("people", "onOpenPlayer", memberId);

    expect(props<{ row: CustomGamePlayer | null }>("sheet").row?.workspace_member_id).toBe(memberId);
    expect(props("sheet").onMakeCaptain).toBeUndefined();
  });
});

describe("the lobby's room", () => {
  it("keeps its chat to itself, even while a match is on", async () => {
    await render(game([lobby(ON_FLOOR)]));

    expect(container.textContent).toContain("teams");
    expect(document.body.textContent).not.toContain(en.chat.title);
    expect(getEnvelope).not.toHaveBeenCalled();
  });

  it("takes the host in once their Draft is seeded", async () => {
    await render(game([lobby(), lobby({ lobby_index: 1, state: "idle" })]));

    fire("lobby1", "onDraft");
    expect(router.push).not.toHaveBeenCalled();
    const [index, options] = write("seedDraft").mutate.mock.calls[0] as [number, { onSuccess: () => void }];
    expect(index).toBe(1);
    act(() => options.onSuccess());

    expect(router.push).toHaveBeenCalledWith("/balancer/mix/3/lobby/B");
  });

  it("takes a seated player in while its bans run, and is linked from their strip", async () => {
    signedInAs(5);
    shown.seat = seated(1);
    await render(game([lobby(), lobby({ lobby_index: 1, ...ON_FLOOR })]));

    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/balancer/mix/3/lobby/B");
    expect(props("seat")).toMatchObject({ roomHref: "/balancer/mix/3/lobby/B" });
  });

  it("never moves a seated host off the page they run the mix from", async () => {
    shown.seat = seated(1);
    await render(game([lobby(), lobby({ lobby_index: 1, ...ON_FLOOR })]));

    expect(router.push).not.toHaveBeenCalled();
    expect(props("seat")).toMatchObject({ roomHref: "/balancer/mix/3/lobby/B" });
  });

  it("moves nobody for a live match, nor for a lobby that is only ready", async () => {
    signedInAs(5);
    shown.seat = seated(1);
    await render(game([lobby(), lobby({ lobby_index: 1, state: "live", live_encounter_id: 51 })]));
    expect(props("seat")).toMatchObject({ roomHref: null });

    await render(game([lobby(), lobby({ lobby_index: 1 })]));

    expect(router.push).not.toHaveBeenCalled();
    expect(props("seat")).toMatchObject({ roomHref: null });
  });
});
