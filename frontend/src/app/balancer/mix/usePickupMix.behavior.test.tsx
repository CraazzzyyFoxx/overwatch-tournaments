// @vitest-environment happy-dom
//
// Adding a player to a mix seeds that player's effective rank into the host's
// own book server-side (`_seed_host_ranks`), so the "My ranks" list and chip
// count in the add-players dialog go stale the moment `setRoster` succeeds
// unless the workspace-player cache is invalidated too. Pinned here rather
// than in the dialog's own test because the dialog never calls `setRoster` --
// that mutation lives in this hook, one level up.
//
// The same goes for the match history: it is written by recording an outcome
// and by undoing one, so every write that returns a game has to drop it.
//
// A tick is optimistic: it shows at once, no answer or read that does not know
// it puts it back, a refused one takes back its own row alone, and the mix is
// read again once the last write of a run is done.
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { MutationCache, QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";
import { WordedError } from "@/lib/worded-error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import type * as CustomGameModule from "@/services/custom-game.service";
import {
  customGameKeys,
  type CustomGame,
  type CustomGamePlayerPatch,
  type MixSelfState,
} from "@/services/custom-game.service";
import { useAuthProfileStore, type AuthProfile } from "@/stores/auth-profile.store";

import { usePickupMix } from "./usePickupMix";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const updateRoster = vi.fn();
const updatePlayer = vi.fn();
const setParticipation = vi.fn();
const listGames = vi.fn();
const getGame = vi.fn();
const listMatches = vi.fn();
const rotation = vi.fn();
const undoMatch = vi.fn();
const postToDiscord = vi.fn();
const setVariantIndex = vi.fn();
const setLobbyCount = vi.fn();
const getMySeat = vi.fn();
const joinMix = vi.fn();
const leaveMix = vi.fn();
const updateMySeat = vi.fn();
const setSelfService = vi.fn();
const postSignup = vi.fn();
const postSummary = vi.fn();
const hardDelete = vi.fn();
const voiceMove = vi.fn();

// Start and the points go through the real service down to `fetch`: the request is what reaches the server.
vi.mock("@/services/custom-game.service", async (importOriginal) => ({
  customGameKeys: (await importOriginal<typeof CustomGameModule>()).customGameKeys,
  customGameService: {
    list: (...args: unknown[]) => listGames(...args),
    getById: (...args: unknown[]) => getGame(...args),
    updateRoster: (...args: unknown[]) => updateRoster(...args),
    updatePlayer: (...args: unknown[]) => updatePlayer(...args),
    listMatches: (...args: unknown[]) => listMatches(...args),
    setParticipation: (...args: unknown[]) => setParticipation(...args),
    rotation: (...args: unknown[]) => rotation(...args),
    undoMatch: (...args: unknown[]) => undoMatch(...args),
    postToDiscord: (...args: unknown[]) => postToDiscord(...args),
    setVariantIndex: (...args: unknown[]) => setVariantIndex(...args),
    setLobbyCount: (...args: unknown[]) => setLobbyCount(...args),
    getMySeat: (...args: unknown[]) => getMySeat(...args),
    joinMix: (...args: unknown[]) => joinMix(...args),
    leaveMix: (...args: unknown[]) => leaveMix(...args),
    updateMySeat: (...args: unknown[]) => updateMySeat(...args),
    setSelfService: (...args: unknown[]) => setSelfService(...args),
    postSignup: (...args: unknown[]) => postSignup(...args),
    postSummary: (...args: unknown[]) => postSummary(...args),
    hardDelete: (...args: unknown[]) => hardDelete(...args),
    voiceOptions: vi.fn(),
    setVoiceChannels: vi.fn(),
    voiceMove: (...args: unknown[]) => voiceMove(...args),
    startMatch: (await importOriginal<typeof CustomGameModule>()).customGameService.startMatch,
    setPointsPerWin: (await importOriginal<typeof CustomGameModule>()).customGameService.setPointsPerWin,
    voiceReturn: vi.fn(),
  },
}));

vi.mock("@/services/workspace-player.service", () => ({
  workspacePlayerKeys: {
    all: (workspaceId: number) => ["workspace-players", workspaceId],
  },
}));

type CoalescedOptions = {
  onEvent: (event: { data?: { resources?: string[]; change?: string } }, schedule: () => void) => void;
  onFlush: () => void;
};
const realtimeCalls: Array<{ topic: unknown } & CoalescedOptions> = [];
// One level below `useInvalidation`, so the hook's own resource bookkeeping is
// exercised while the websocket is not.
vi.mock("@/hooks/useRealtimeCoalescedRefetch", () => ({
  useRealtimeCoalescedRefetch: (topic: unknown, options: CoalescedOptions) => {
    realtimeCalls.push({ topic, ...options });
  },
}));

vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), apiError: vi.fn(), dismissFailures: vi.fn() },
  showFailure: vi.fn(),
}));
// Echoes the key under `voice.` with its values, so the voice refusals and reports read as their own message keys.
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `voice.${key}:${Object.values(values).join(",")}` : `voice.${key}`,
}));

const WORKSPACE_ID = 7;
const GAME_ID = 11;


/** The mix's own settings, all at their defaults. */
const SETTINGS = {
  points_per_win: 0,
  rating_mode: "points",
  team_names: {},
  workspace_discord_channel_id: null,
};

function game(overrides: Record<string, unknown> = {}) {
  return {
    id: GAME_ID,
    workspace_id: WORKSPACE_ID,
    host_user_id: 1,
    co_hosts: [],
    host_display_name: null,
    name: "Tonight",
    status: "draft",
    settings: SETTINGS,
    created_at: null,
    roster_shape: null,
    lobby_count: 1,
    lobbies: [
      {
        lobby_index: 0,
        balance_result: null,
        selected_variant_index: 0,
        next_map_id: null,
        balanced_at: null,
        lineup_recorded: true,
        matches_count: 0,
      },
    ],
    self_signup: "closed",
    self_role_edit: false,
    matches_count: 0,
    last_match_at: null,
    ...overrides,
  };
}

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

/** A roster row; the fields a tick never touches stay at their defaults. */
function player(memberId: number, overrides: Record<string, unknown> = {}) {
  return {
    id: memberId,
    workspace_member_id: memberId,
    display_name: null,
    identity: null,
    sort_order: memberId,
    participation: "pool",
    role_selection_mode: "all_ranked",
    is_flex: false,
    roles: null,
    ranks: {},
    rank_sources: {},
    author_ranks: {},
    away: false,
    lobby_pin: null,
    current_lobby: null,
    ...overrides,
  };
}

/** Who is in play as the page shows it, by member: the cached mix. */
function shownParticipation(client: QueryClient) {
  const cached = client.getQueryData<CustomGame>(["custom-games", WORKSPACE_ID, GAME_ID]);
  return Object.fromEntries((cached?.players ?? []).map((row) => [row.workspace_member_id, row.participation]));
}

type HarnessApi = {
  patchPlayer: (workspaceMemberId: number, patch: CustomGamePlayerPatch) => void;
  tickAll: () => void;
  setRoster: (ids: number[]) => void;
  applyRotationHints: () => void;
  undoMatch: (matchId: number) => void;
  postToDiscord: (variantIndex: number) => void;
  setVariantIndex: (index: number) => void;
  voiceMove: (lobbyIndex: number | null) => void;
  startMatch: (lobbyIndex: number, flipOpener: boolean) => void;
  setPointsPerWin: (points: number) => Promise<unknown>;
  joinMix: () => void;
  postSummary: () => void;
  hardDeleteMix: () => void;
  mySeat: MixSelfState | undefined;
  client: QueryClient;
  activeLobby: number;
  myQueuePosition: number | null;
};

/** Exposes the mutations these tests drive, plus the shared `QueryClient`, to assertions. */
function Harness({
  onReady,
  initialLobby,
  seatEnabled,
}: {
  onReady: (api: HarnessApi) => void;
  initialLobby?: number;
  seatEnabled?: boolean;
}) {
  const client = useQueryClient();
  const {
    patchPlayer,
    tickAll,
    setRoster,
    applyRotationHints,
    undoMatch: undo,
    postToDiscord: post,
    setVariantIndex: paging,
    voiceMove: move,
    startMatch: start,
    setPointsPerWin,
    joinMix: join,
    postSummary: summary,
    hardDeleteMix,
    mySeatQuery,
    activeLobby,
    myQueuePosition,
  } = usePickupMix(WORKSPACE_ID, GAME_ID, { initialLobby, seatEnabled });
  onReady({
    patchPlayer: (workspaceMemberId, patch) => patchPlayer.mutate({ workspaceMemberId, patch }),
    tickAll: () => tickAll.mutate(),
    setRoster: (ids) => setRoster.mutate(ids),
    applyRotationHints: () => applyRotationHints.mutate(),
    undoMatch: (matchId) => undo.mutate(matchId),
    postToDiscord: (variantIndex) => post.mutate({ lobbyIndex: 0, variantIndex }),
    setVariantIndex: (index) => paging.mutate({ lobbyIndex: 0, variantIndex: index }),
    voiceMove: (lobbyIndex) => move.mutate(lobbyIndex),
    startMatch: (lobbyIndex, flipOpener) => start.mutate({ lobbyIndex, flipOpener }),
    setPointsPerWin: (points) => setPointsPerWin.mutateAsync(points),
    joinMix: () => join.mutate(),
    postSummary: () => summary.mutate(),
    hardDeleteMix: () => hardDeleteMix.mutate(),
    mySeat: mySeatQuery.data,
    client,
    activeLobby,
    myQueuePosition,
  });
  return null;
}

/** Mounts the hook and returns a reader of its latest render, for state that moves after mount. */
async function mountLatest(initialLobby?: number, seatEnabled = false) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const client = new QueryClient({
    mutationCache: new MutationCache(mutationFailures),
    defaultOptions: { queries: { retry: false } },
  });
  let api: HarnessApi | null = null;
  await act(async () => {
    createRoot(container).render(
      <QueryClientProvider client={client}>
        <Harness onReady={(value) => (api = value)} initialLobby={initialLobby} seatEnabled={seatEnabled} />
      </QueryClientProvider>,
    );
  });
  // Settle independent detail, rotation and workspace-list reads.
  await act(async () => {
    await tick();
  });
  await act(async () => {
    await tick();
  });
  if (!api) throw new Error("hook did not render");
  return () => api as HarnessApi;
}

async function mount() {
  return (await mountLatest())();
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
  realtimeCalls.length = 0;
  listGames.mockResolvedValue({ items: [game()], next_before_id: null });
  getGame.mockResolvedValue(game({ players: [] }));
  updateRoster.mockResolvedValue(game({ players: [] }));
  listMatches.mockResolvedValue([]);
  rotation.mockResolvedValue([]);
  undoMatch.mockResolvedValue(game({ players: [] }));
  postToDiscord.mockResolvedValue({ status: "queued", channel_id: "123" });
  setVariantIndex.mockResolvedValue(
    game({
      players: [],
      lobbies: [
        {
          lobby_index: 0,
          balance_result: null,
          selected_variant_index: 2,
          next_map_id: null,
          balanced_at: null,
          lineup_recorded: true,
          matches_count: 0,
        },
      ],
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useAuthProfileStore.setState({ status: "anonymous", user: undefined });
});

describe("a seat read is one account's", () => {
  const signIn = (id: number | null) =>
    act(async () => {
      useAuthProfileStore.setState(
        id === null
          ? { status: "anonymous", user: undefined }
          : { status: "authenticated", user: { id } as AuthProfile },
      );
      await tick();
    });
  const seat = (total: number) => ({ custom_game_id: GAME_ID, seat: { evening_rank_change: total } });

  it("gives the next account in the same tab nothing of the last one's", async () => {
    await signIn(1);
    getMySeat.mockResolvedValue(seat(137));
    const api = await mountLatest(undefined, true);
    expect(api().mySeat?.seat?.evening_rank_change).toBe(137);

    getMySeat.mockReturnValue(new Promise(() => {}));
    await signIn(null);
    expect(api().mySeat).toBeUndefined();
    await signIn(2);
    expect(api().mySeat).toBeUndefined();
  });

  it("keeps an answer that comes late for whoever asked", async () => {
    await signIn(1);
    getMySeat.mockReturnValue(new Promise(() => {}));
    const answer = Promise.withResolvers<unknown>();
    joinMix.mockReturnValue(answer.promise);
    const api = await mountLatest(undefined, true);
    await act(async () => {
      api().joinMix();
      await tick();
    });

    await signIn(2);
    await act(async () => {
      answer.resolve(seat(137));
      await tick();
    });
    expect(api().mySeat).toBeUndefined();
    const seatOf = (account: number) => api().client.getQueryData(["custom-games", WORKSPACE_ID, GAME_ID, "me", account]);
    expect(seatOf(1)).toEqual(seat(137));
    expect(seatOf(2)).toBeUndefined();
  });
});

describe("the evening's results on their way to Discord", () => {
  const withPost = (status: string) =>
    game({ status: "completed", discord_posts: [{ id: 1, slot: "summary", kind: "mix.summary", status }] });

  it("claims nothing itself and reads the mix again until the post has an outcome", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    postSummary.mockResolvedValue({ status: "queued", channel_id: "555" });
    getGame.mockResolvedValue(withPost("pending"));
    const api = await mountLatest();
    await act(async () => {
      api().postSummary();
      await tick();
      await tick();
    });
    expect(notify.success).not.toHaveBeenCalled();

    const later = () =>
      act(async () => {
        vi.advanceTimersByTime(5_000);
        await tick();
        await tick();
      });
    const reads = getGame.mock.calls.length;
    getGame.mockResolvedValue(withPost("lost"));
    await later();
    expect(getGame).toHaveBeenCalledTimes(reads + 1);

    await later();
    expect(getGame).toHaveBeenCalledTimes(reads + 1);
  });

  it("stops asking once a read fails, though the mix on screen still says pending", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    getGame.mockResolvedValue(withPost("pending"));
    await mountLatest();
    const reads = getGame.mock.calls.length;
    getGame.mockRejectedValue(new Error("down"));
    for (let turn = 0; turn < 3; turn += 1) {
      await act(async () => {
        vi.advanceTimersByTime(5_000);
        await tick();
        await tick();
      });
    }
    expect(getGame).toHaveBeenCalledTimes(reads + 1);
  });
});

describe("usePickupMix", () => {
  it("asks the server to start the lobby with the opener the host swapped, and shows the pre-game it answers", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    const started = game({
      players: [],
      lobbies: [{ ...game().lobbies[0], state: "pregame", live_encounter_id: 50, opener_index: 1 }],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify(started), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const { startMatch, client } = await mount();

    await act(async () => {
      startMatch(0, true);
      await tick();
      await tick();
    });

    expect(sent).toEqual([
      {
        url: `/api/v1/balancer/workspaces/${WORKSPACE_ID}/custom-games/${GAME_ID}/match/start`,
        method: "POST",
        body: { lobby_index: 0, flip_opener: true },
      },
    ]);
    expect(client.getQueryData<{ lobbies: { state?: string }[] }>(["custom-games", WORKSPACE_ID, GAME_ID])?.lobbies[0].state).toBe(
      "pregame",
    );
  });

  it("writes the points through the mix alone, and drops the account settings' older copy", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    const saved = game({ players: [], settings: { ...SETTINGS, points_per_win: 75 } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify(saved), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const { setPointsPerWin, client } = await mount();
    client.setQueryData(["mix-preferences"], { points_by_discipline: { overwatch: 50 } });

    await act(async () => {
      await setPointsPerWin(75);
      await tick();
    });

    expect(sent).toEqual([
      {
        url: `/api/v1/balancer/workspaces/${WORKSPACE_ID}/custom-games/${GAME_ID}/points-per-win`,
        method: "PUT",
        body: { points_per_win: 75 },
      },
    ]);
    expect(client.getQueryData<CustomGame>(["custom-games", WORKSPACE_ID, GAME_ID])?.settings.points_per_win).toBe(75);
    expect(client.getQueryData(["mix-preferences"])).toBeUndefined();
  });

  it("says why the points were refused, and lets the editor know", async () => {
    const refusal = new Response(JSON.stringify({ detail: "Only the host" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
    vi.stubGlobal("fetch", vi.fn(async () => refusal));
    const { setPointsPerWin } = await mount();

    await act(async () => {
      await expect(setPointsPerWin(75)).rejects.toBeInstanceOf(ApiError);
    });

    expect(vi.mocked(notify.apiError).mock.calls[0]?.[1]).toMatchObject({ title: "voice.points" });
  });

  it("keeps the route game pinned when the workspace list contains a different mix", async () => {
    listGames.mockResolvedValue({ items: [game({ id: 99 })], next_before_id: null });
    const { setRoster } = await mount();
    expect(getGame).toHaveBeenCalledWith(GAME_ID, WORKSPACE_ID);
    expect(listMatches).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID);
    await act(async () => {
      setRoster([9]);
      await tick();
    });
    expect(updateRoster).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, [9]);
    expect(getGame.mock.calls.every(([id]) => id === GAME_ID)).toBe(true);
  });

  it("keeps a room's requested lobby while the mix detail is still loading", async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    getGame.mockReturnValueOnce(promise);

    const latest = await mountLatest(1);
    expect(latest().activeLobby).toBe(1);

    await act(async () => {
      resolve(game({ players: [], lobby_count: 2 }));
      await tick();
    });
    expect(latest().activeLobby).toBe(1);
  });

  it("drops a requested lobby the loaded mix does not have", async () => {
    const latest = await mountLatest(1);
    expect(latest().activeLobby).toBe(0);
  });

  it("invalidates the workspace-player cache after updating the roster", async () => {
    const { setRoster, client } = await mount();
    // Seed a cache entry the same way the add-players dialog's queries would,
    // so there is something to observe going stale.
    const playerKey = ["workspace-players", WORKSPACE_ID];
    client.setQueryData(playerKey, { total: 3 });
    expect(client.getQueryState(playerKey)?.isInvalidated).toBe(false);

    await act(async () => {
      setRoster([9]);
      await tick();
      await tick();
    });

    expect(updateRoster).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, [9]);
    expect(client.getQueryState(playerKey)?.isInvalidated).toBe(true);
  });

  it("refetches the match history after undoing a match", async () => {
    const { undoMatch: undo } = await mount();
    // The panel renders this list; the undo removes a row from it server-side,
    // so a cache left alone would keep showing a match that no longer exists.
    const before = listMatches.mock.calls.length;

    await act(async () => {
      undo(5);
      await tick();
      await tick();
    });

    expect(undoMatch).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, 5);
    expect(listMatches.mock.calls.length).toBeGreaterThan(before);
  });

  it("posts the matchup to Discord without disturbing the mix cache", async () => {
    const { postToDiscord: post, client } = await mount();
    const gameKey = ["custom-games", WORKSPACE_ID, GAME_ID];
    expect(client.getQueryState(gameKey)?.isInvalidated).toBe(false);

    await act(async () => {
      post(1);
      await tick();
      await tick();
    });

    expect(postToDiscord).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, 0, 1);
    // Nothing about the mix changed, so a refetch would be pure noise.
    expect(client.getQueryState(gameKey)?.isInvalidated).toBe(false);
  });

  it("pages the mix optimistically, without dragging the other caches along", async () => {
    const { setVariantIndex: page, client } = await mount();
    const gameKey = ["custom-games", WORKSPACE_ID, GAME_ID];
    const matchesBefore = listMatches.mock.calls.length;
    // Never resolves: the cached game must already carry the new option, or a
    // host clicking through the pager watches it lag a round trip behind.
    setVariantIndex.mockReturnValueOnce(Promise.withResolvers<unknown>().promise);

    await act(async () => {
      page(2);
      await tick();
    });

    expect(setVariantIndex).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, 0, 2);
    expect(
      client.getQueryData<{ lobbies: { selected_variant_index: number }[] }>(gameKey)?.lobbies[0]
        .selected_variant_index,
    ).toBe(2);
    // A view change: roster, history and rotation all say exactly what they said.
    expect(listMatches.mock.calls.length).toBe(matchesBefore);
  });

  it("does not show an option before the server takes it when it seats somebody another lobby has", async () => {
    const option = (...ids: number[]) => ({ teams: [{ roster: { damage: ids.map(String) } }] });
    getGame.mockResolvedValue(
      game({
        lobby_count: 2,
        lobbies: [
          { ...game().lobbies[0], balance_result: { variants: [option(1), option(1, 2), option(1, 3)] } },
          { ...game().lobbies[0], lobby_index: 1 },
        ],
        players: [player(1, { current_lobby: 0 }), player(2), player(3, { current_lobby: 1 })],
      }),
    );
    setVariantIndex.mockReturnValue(Promise.withResolvers<unknown>().promise);
    const { setVariantIndex: page, client } = await mount();
    const shownOption = () =>
      client.getQueryData<CustomGame>(["custom-games", WORKSPACE_ID, GAME_ID])?.lobbies[0].selected_variant_index;

    await act(async () => {
      page(1);
      await tick();
    });
    expect(shownOption()).toBe(1);

    await act(async () => {
      page(2);
      await tick();
    });
    expect(setVariantIndex).toHaveBeenLastCalledWith(WORKSPACE_ID, GAME_ID, 0, 2);
    expect(shownOption()).toBe(1);
  });

  it("subscribes to this workspace's invalidation topic and refetches both caches on pickup_mix", async () => {
    const { client } = await mount();
    const playerKey = ["workspace-players", WORKSPACE_ID];
    const gameKey = ["custom-games", WORKSPACE_ID];
    client.setQueryData(playerKey, { total: 3 });
    client.setQueryData(gameKey, []);

    // The mock records every render, not every effect run; the topic must be
    // stable across them regardless.
    expect(realtimeCalls.length).toBeGreaterThan(0);
    const latest = realtimeCalls[realtimeCalls.length - 1];
    expect(latest.topic).toBe(`workspace:${WORKSPACE_ID}:invalidation`);

    latest.onEvent({ data: { resources: ["workspace.pickup_mix"] } }, () => {});
    latest.onFlush();

    expect(client.getQueryState(playerKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(gameKey)?.isInvalidated).toBe(true);
  });

  it("reads the scoreboard again once a result is recorded, not on a host's other edits", async () => {
    const { client } = await mount();
    const key = customGameKeys.stats(WORKSPACE_ID, null, "overwatch");
    client.setQueryData(key, { since: null, members: [], mixes: 0, matches: 0 });
    const echo = () =>
      act(async () => {
        const latest = realtimeCalls[realtimeCalls.length - 1];
        latest.onEvent({ data: { resources: ["workspace.pickup_mix"] } }, () => {});
        latest.onFlush();
        await tick();
        await tick();
      });

    listGames.mockResolvedValue({ items: [game({ name: "Renamed" })], next_before_id: null });
    await echo();
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);

    listGames.mockResolvedValue({ items: [game({ matches_count: 1 })], next_before_id: null });
    await echo();
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  // A finished mix is in no list of open ones: these never change while its results leave the scoreboard.
  describe("the scoreboard after a finished mix is deleted", () => {
    const key = customGameKeys.stats(WORKSPACE_ID, null, "overwatch");
    const mountScored = async () => {
      const api = await mount();
      api.client.setQueryData(key, { since: null, members: [], mixes: 1, matches: 3 });
      return api;
    };

    it("is read again by whoever deleted it", async () => {
      hardDelete.mockResolvedValue(undefined);
      const { client, hardDeleteMix } = await mountScored();
      await act(async () => {
        hardDeleteMix();
        await tick();
        await tick();
      });
      expect(hardDelete).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID);
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    });

    it("is read again by everybody else, and by no other edit", async () => {
      const { client } = await mountScored();
      const told = (change: string) => {
        const pickupMix = realtimeCalls.findLast((call) => call.topic === `workspace:${WORKSPACE_ID}:pickup_mix`);
        pickupMix?.onEvent({ data: { change } }, pickupMix.onFlush);
      };

      told("roster");
      expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      told("hard_delete");
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    });
  });

  it("applies every rotation hint in one atomic write, then reseeds the caches", async () => {
    getGame.mockResolvedValueOnce(
      game({
        players: [
          {
            id: 1,
            workspace_member_id: 9,
            display_name: null,
            identity: { provider: "battlenet", handle: "Aria#1111" },
            sort_order: 0,
            participation: "benched",
            role_selection_mode: "all_ranked",
            is_flex: false,
            roles: null,
            ranks: {},
            rank_sources: {},
            author_ranks: {},
          },
        ],
      }),
    );
    rotation.mockResolvedValueOnce([
      {
        workspace_member_id: 9,
        status: "must_play",
        reason: "owed_seat",
        consecutive_sat: 1,
        consecutive_played: 0,
        games_played: 2,
      },
    ]);
    setParticipation.mockResolvedValue(game({ players: [] }));

    const { applyRotationHints } = await mount();

    await act(async () => {
      applyRotationHints();
      await tick();
      await tick();
      await tick();
    });

    // Owed a seat: one request moves the whole verdict, so there is no
    // per-row race for the cache to reconcile afterwards.
    expect(setParticipation).toHaveBeenCalledTimes(1);
    expect(setParticipation).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, [
      { workspace_member_id: 9, participation: "must_play" },
    ]);
    expect(updatePlayer).not.toHaveBeenCalled();
  });

  it("never calls the server when the lineup already matches every hint", async () => {
    getGame.mockResolvedValueOnce(
      game({
        players: [
          {
            id: 1,
            workspace_member_id: 9,
            display_name: null,
            identity: { provider: "battlenet", handle: "Aria#1111" },
            sort_order: 0,
            participation: "must_play",
            role_selection_mode: "all_ranked",
            is_flex: false,
            roles: null,
            ranks: {},
            rank_sources: {},
            author_ranks: {},
          },
        ],
      }),
    );
    rotation.mockResolvedValueOnce([
      {
        workspace_member_id: 9,
        status: "must_play",
        reason: "owed_seat",
        consecutive_sat: 1,
        consecutive_played: 0,
        games_played: 2,
      },
    ]);

    const { applyRotationHints } = await mount();

    await act(async () => {
      applyRotationHints();
      await tick();
      await tick();
    });

    expect(setParticipation).not.toHaveBeenCalled();
  });

  // Each lobby's rotation leaves out whoever is pinned to another lobby, so lobby A's read alone -- the overview's --
  // would rank a player pinned to B as if they had never sat out.
  it("ranks a waiting player pinned to lobby B by their real sit-out while the overview shows lobby A", async () => {
    const lobby = (lobbyIndex: number) => ({
      lobby_index: lobbyIndex,
      balance_result: null,
      selected_variant_index: 0,
      next_map_id: null,
      balanced_at: null,
      lineup_recorded: true,
      matches_count: 0,
    });
    const history = (memberId: number, sat: number) => ({
      workspace_member_id: memberId,
      status: "neutral",
      reason: "default",
      consecutive_sat: sat,
      consecutive_played: 0,
      games_played: 0,
    });
    // The newcomer (2) comes first in host order; the player pinned to B (1) has sat out three maps.
    getGame.mockResolvedValue(
      game({ lobby_count: 2, lobbies: [lobby(0), lobby(1)], players: [player(2, { sort_order: 0 }), player(1, { sort_order: 1, lobby_pin: 1 })] }),
    );
    rotation.mockImplementation((_workspaceId: number, _gameId: number, lobbyIndex: number) =>
      Promise.resolve(lobbyIndex === 1 ? [history(1, 3), history(2, 0)] : [history(2, 0)]),
    );
    getMySeat.mockResolvedValue({
      custom_game_id: GAME_ID,
      lobby_count: 2,
      seat: {
        participation: "pool",
        roles: null,
        is_flex: false,
        workspace_member_id: 1,
        away: false,
        voice_url: null,
        ranks: {},
        current_lobby: null,
      },
    });

    const latest = await mountLatest(undefined, true);
    await act(async () => {
      await tick();
      await tick();
    });

    expect(latest().activeLobby).toBe(0);
    expect(latest().myQueuePosition).toBe(1);
  });

  it("says a voice refusal in the reader's language, and anything else as the server's failure, once each", async () => {
    // The balancer refuses a misconfigured move with a bare slug detail
    // (`HTTPException(409, detail="general_voice_not_configured")`), which
    // `parseApiError` carries as the message. Showing that slug to a host is
    // showing them an internal name for a setting they can fix.
    voiceMove.mockRejectedValueOnce(
      new ApiError(409, [{ msg: "general_voice_not_configured", code: "conflict" }]),
    );
    const { voiceMove: move } = await mount();

    await act(async () => {
      move(0);
      await tick();
      await tick();
    });

    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(
      new WordedError("voice.general_voice_not_configured"),
      { title: "voice.voiceMove", row: expect.anything() },
    );

    voiceMove.mockRejectedValueOnce(new ApiError(500, [{ msg: "boom", code: "error" }]));

    await act(async () => {
      move(0);
      await tick();
      await tick();
    });

    expect(notify.apiError).toHaveBeenCalledTimes(2);
    expect(notify.apiError).toHaveBeenLastCalledWith(expect.any(ApiError), {
      title: "voice.voiceMove",
      row: expect.anything(),
    });
  });
});

describe("usePickupMix voice report", () => {
  async function moveWith(report: unknown) {
    voiceMove.mockResolvedValueOnce(report);
    const { voiceMove: move } = await mount();
    await act(async () => {
      move(0);
      await tick();
    });
  }
  const result = (name: string, status: string) => ({ workspace_member_id: null, name, status, channel_id: null });

  it("names whoever was not moved, by the reason", async () => {
    await moveWith({
      moved: 1,
      results: [
        result("Aria", "not_in_voice"),
        result("Bolt", "moved"),
        result("Cleo", "no_discord_link"),
        result("Dax", "not_in_voice"),
      ],
    });

    expect(notify.success).not.toHaveBeenCalled();
    expect(notify.warning).toHaveBeenCalledTimes(1);
    expect(notify.warning).toHaveBeenCalledWith(
      "voice.report.moved:1",
      expect.objectContaining({
        description: "voice.status.not_in_voice: Aria, Dax\nvoice.status.no_discord_link: Cleo",
      }),
    );
  });

  it("is a plain success when everybody moved", async () => {
    await moveWith({ moved: 1, results: [result("Bolt", "moved")] });

    expect(notify.success).toHaveBeenCalledWith("voice.report.moved:1");
    expect(notify.warning).not.toHaveBeenCalled();
  });
});

describe("usePickupMix ticks", () => {
  const BENCH: CustomGamePlayerPatch = { participation: "benched" };
  const answer = (first: string, second: string, name = "Tonight") =>
    game({ name, players: [player(1, { participation: first }), player(2, { participation: second })] });

  /** Two players in play, both unticked in a row; the server's two answers are held. */
  async function untickBoth() {
    getGame.mockResolvedValue(answer("pool", "pool"));
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    updatePlayer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { patchPlayer, client } = await mount();
    await act(async () => {
      patchPlayer(1, BENCH);
      patchPlayer(2, BENCH);
      await tick();
    });
    const settle = (land: () => void) =>
      act(async () => {
        land();
        await tick();
        await tick();
      });
    return { client, first, second, settle };
  }

  it("shows a tick before the server answers, on its row alone", async () => {
    getGame.mockResolvedValue(answer("pool", "pool"));
    updatePlayer.mockReturnValueOnce(Promise.withResolvers<unknown>().promise);
    const { patchPlayer, client } = await mount();

    await act(async () => {
      patchPlayer(1, BENCH);
      await tick();
    });

    expect(updatePlayer).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, 1, BENCH);
    expect(shownParticipation(client)).toEqual({ 1: "benched", 2: "pool" });
  });

  /** The mix's realtime echo, which reads it again. */
  function echo() {
    const latest = realtimeCalls[realtimeCalls.length - 1];
    latest.onEvent({ data: { resources: ["workspace.pickup_mix"] } }, () => {});
    latest.onFlush();
  }
  const cachedName = (client: QueryClient) =>
    client.getQueryData<CustomGame>(["custom-games", WORKSPACE_ID, GAME_ID])?.name;
  const both = { 1: "benched", 2: "benched" };

  it.each(["in order", "out of order"])("keeps two quick ticks when their answers land %s", async (order) => {
    const { client, first, second, settle } = await untickBoth();
    const seen: unknown[] = [];
    const unsubscribe = client.getQueryCache().subscribe(() => seen.push(shownParticipation(client)));
    const readsBefore = getGame.mock.calls.length;
    getGame.mockResolvedValue(answer("benched", "benched", "Read again"));
    // Each answer is as old as its write: neither knows of the other tick.
    const lands = [
      () => first.resolve(answer("benched", "pool", "First")),
      () => second.resolve(answer("pool", "benched", "Second")),
    ];
    if (order === "out of order") lands.reverse();

    await settle(lands[0]);
    // The other one is still on its way: too early to read.
    expect(getGame.mock.calls.length).toBe(readsBefore);
    await settle(lands[1]);
    unsubscribe();

    expect(getGame.mock.calls.length).toBe(readsBefore + 1);
    expect(cachedName(client)).toBe("Read again");
    expect(shownParticipation(client)).toEqual(both);
    expect(seen.filter((state) => JSON.stringify(state) !== JSON.stringify(both))).toEqual([]);
  });

  it("keeps a tick still on its way when the mix is read again without it", async () => {
    const { client, first, second, settle } = await untickBoth();
    // The first tick's own echo: the server has not written the second one yet.
    getGame.mockResolvedValue(answer("benched", "pool", "Echo"));

    await settle(() => {
      first.resolve(answer("benched", "pool"));
      echo();
    });
    // The read did land; only the pending tick is laid over it.
    expect(cachedName(client)).toBe("Echo");
    expect(shownParticipation(client)).toEqual(both);

    getGame.mockResolvedValue(answer("benched", "benched"));
    await settle(() => second.resolve(answer("benched", "benched")));
    expect(shownParticipation(client)).toEqual(both);
  });

  it("drops a read that began before the last write was done", async () => {
    const { client, first, second, settle } = await untickBoth();
    const early = Promise.withResolvers<unknown>();
    getGame.mockReturnValueOnce(early.promise);
    await settle(() => {
      first.resolve(answer("benched", "pool"));
      echo();
    });
    getGame.mockResolvedValue(answer("benched", "benched", "Read again"));
    await settle(() => second.resolve(answer("benched", "benched")));

    await settle(() => early.resolve(answer("benched", "pool", "Early")));

    expect(cachedName(client)).toBe("Read again");
    expect(shownParticipation(client)).toEqual(both);
  });

  it("ends on the server's row when two quick edits of one player are both refused", async () => {
    getGame.mockResolvedValue(answer("pool", "pool"));
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    updatePlayer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { patchPlayer, client } = await mount();
    await act(async () => {
      patchPlayer(1, BENCH);
      await tick();
      patchPlayer(1, { participation: "must_play" });
      await tick();
    });
    expect(shownParticipation(client)).toEqual({ 1: "must_play", 2: "pool" });
    // A read is never as quick as a bare resolved mock: that one lands before the refused write stops counting.
    getGame.mockImplementation(async () => {
      await tick();
      return answer("pool", "pool");
    });

    for (const write of [first, second]) {
      await act(async () => {
        write.reject(new ApiError(409, [{ msg: "mix_closed", code: "conflict" }]));
        await tick();
        await tick();
        await tick();
      });
    }

    // The second edit's own "before" is the first one, which the server never took.
    expect(shownParticipation(client)).toEqual({ 1: "pool", 2: "pool" });
  });

  it("takes back a refused tick alone", async () => {
    const { client, first, settle } = await untickBoth();

    await settle(() => first.reject(new ApiError(409, [{ msg: "mix_closed", code: "conflict" }])));

    expect(shownParticipation(client)).toEqual({ 1: "pool", 2: "benched" });
    expect(notify.apiError).toHaveBeenCalledTimes(1);
    expect(notify.apiError).toHaveBeenCalledWith(
      expect.any(ApiError),
      expect.objectContaining({ title: "voice.player" }),
    );
  });

  it("ticks everybody present at once and leaves whoever stepped away", async () => {
    getGame.mockResolvedValue(
      game({
        players: [
          player(1, { participation: "benched" }),
          player(2, { participation: "benched", away: true }),
          player(3, { participation: "must_play" }),
          player(4),
        ],
      }),
    );
    setParticipation.mockResolvedValue(game({ players: [] }));
    const { tickAll } = await mount();

    await act(async () => {
      tickAll();
      await tick();
    });

    expect(setParticipation).toHaveBeenCalledTimes(1);
    expect(setParticipation).toHaveBeenCalledWith(WORKSPACE_ID, GAME_ID, [
      { workspace_member_id: 1, participation: "pool" },
    ]);
  });
});
