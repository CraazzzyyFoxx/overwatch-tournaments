// @vitest-environment happy-dom
//
// One lobby of a mix as a card. What is pinned here:
//
//  1. the table is read from the stored balance: who sits where and at what rating, face to face by lane or by role,
//     and before there are teams the format's free seats;
//  2. each state offers its own next step and nothing else: form, start, record, or a pointer to the lobby's room;
//  3. a started lineup is frozen (no rebuild, pager, swap, captaincy or map change) until its result or a cancel;
//  4. forming over an unrecorded lineup, starting with someone away and cancelling a match all ask first;
//  5. everything written names THIS lobby: its option index and its global team index;
//  6. a viewer reads the same table without a single write, and the shared screenshot carries no controls.
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { CustomGame, CustomGameLobby, CustomGameMatch, CustomGamePlayer } from "@/services/custom-game.service";
import { catalogMap, catalogMode } from "@/test/catalog";
import type { CatalogEntityRead } from "@/types/catalog.types";

import { PickupTeamsPanel } from "./PickupTeamsPanel";
import { DEADLOCK_OWNER, LOL_OWNER, OW_OWNER, OW_SHAPE } from "./mix-owner.fixture";
import type { BotLobbyOptions } from "./pickup-bot-lobby";
import type { MixOwner } from "./pickup-lineup";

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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));
// dnd-kit resolves its own React copy under pnpm (see PickupPlayerSheet.behavior.test.tsx), so it renders inertly here
// and a drop is delivered by calling the context's own handler.
type Grab = { active: { data: { current: unknown } } };
type Drop = { active: { id: string }; over: { id: string } | null };
type SeatHook = { id: string; data: unknown; disabled?: boolean };
const dnd = vi.hoisted(() => ({
  grab: undefined as ((event: Grab) => void) | undefined,
  drop: undefined as ((event: Drop) => void) | undefined,
  useDraggable: vi.fn((_: SeatHook) => ({ listeners: {}, setNodeRef: () => {}, isDragging: false })),
  useDroppable: vi.fn((_: SeatHook) => ({ setNodeRef: () => {}, isOver: false }))
}));
vi.mock("@dnd-kit/core", () => ({
  DndContext: ({
    children,
    onDragStart,
    onDragEnd
  }: {
    children: React.ReactNode;
    onDragStart: (event: Grab) => void;
    onDragEnd: (event: Drop) => void;
  }) => {
    dnd.grab = onDragStart;
    dnd.drop = onDragEnd;
    return children;
  },
  pointerWithin: () => [],
  DragOverlay: () => null,
  PointerSensor: class {},
  KeyboardSensor: class {},
  useSensor: () => null,
  useSensors: () => [],
  useDraggable: dnd.useDraggable,
  useDroppable: dnd.useDroppable
}));
// The rasteriser is the export pipeline's, not this panel's.
const captureSpies = vi.hoisted(() => ({
  ref: { current: null as HTMLDivElement | null },
  capture: vi.fn(),
  capturing: false
}));
vi.mock("@/hooks/useNodeCapture", () => ({ useNodeCapture: () => captureSpies }));
const notifySpies = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: notifySpies }));

const handlers = {
  onBalance: vi.fn(),
  onDraft: vi.fn(),
  onVariantIndexChange: vi.fn(),
  onRecordOutcome: vi.fn(),
  onSetPoints: vi.fn(async (_: number) => {}),
  onStartMatch: vi.fn(),
  onCancelMatch: vi.fn(),
  onMakeCaptain: vi.fn(),
  onOpenPlayer: vi.fn(),
  onNextMapChange: vi.fn(),
  onLobbyCodeChange: vi.fn(async (_: string | null) => {}),
  onRenameTeam: vi.fn(),
  onSwapSeats: vi.fn(),
  onPostToDiscord: vi.fn()
};

const IDLE = {
  balancing: false,
  drafting: false,
  starting: false,
  recording: false,
  cancelling: false,
  settingNextMap: false,
  posting: false
};

// One lobby, rated once: an option only says who sits where. DemonDimon prefers tank, so a damage seat is off-role.
const PLAYERS = {
  "7": { name: "karin", ratings: { Tank: 2900, Damage: 3100 }, role_preferences: ["Tank"] },
  "8": { name: "DemonDimon", ratings: { Tank: 3900, Damage: 4100 }, role_preferences: ["Tank", "Damage"] },
  "9": { name: "Tolgrn", ratings: { Support: 3450 } }
};

function variant([tank, damage]: [string, string] = ["7", "8"], extra: Record<string, unknown> = {}) {
  return {
    teams: [
      { id: 1, average_mmr: 3000, roster: { Tank: [tank], Damage: [damage] } },
      { id: 2, average_mmr: 2950, roster: { Support: ["9"] } }
    ],
    statistics: {},
    benched: [],
    ...extra
  };
}

function balance(variants: unknown[], feasibility: unknown = null) {
  return { players: PLAYERS, feasibility, variants };
}

const SETTINGS: CustomGame["settings"] = { points_per_win: 0, rating_mode: "points", team_names: {}, workspace_discord_channel_id: null };
const WITH_CHANNEL = { ...SETTINGS, workspace_discord_channel_id: "123" };

const CONTROL = catalogMode(1, "Control");
const HYBRID = catalogMode(2, "Hybrid");
const MAPS = [
  catalogMap(5, HYBRID, { name: "King's Row" }),
  catalogMap(6, CONTROL, { name: "Ilios" }),
  catalogMap(7, CONTROL, { name: "Busan" })
];

function lobbyRow(overrides: Partial<CustomGameLobby> = {}): CustomGameLobby {
  return {
    lobby_index: 0,
    // The last option seats karin at damage, where she is rated 3100.
    balance_result: balance([variant(), variant(), variant(["8", "7"])]),
    selected_variant_index: 0,
    next_map_id: null,
    lobby_code: null,
    balanced_at: "2026-01-01T00:00:00Z",
    team1_voice_channel_id: null,
    team2_voice_channel_id: null,
    lineup_recorded: true,
    matches_count: 0,
    live_encounter_id: null,
    state: "ready",
    live_started_at: null,
    ...overrides
  };
}

const EMPTY = { balance_result: null, balanced_at: null, state: "idle" } as const;
const LIVE = { state: "live", live_encounter_id: 50, live_started_at: "2026-01-01T20:00:00Z" } as const;
const PREGAME = { ...LIVE, state: "pregame" } as const;

function game(overrides: Partial<CustomGame> = {}): CustomGame {
  return {
    id: 3,
    workspace_id: 7,
    discipline: "overwatch",
    host_user_id: 9,
    co_hosts: [],
    host_display_name: null,
    name: "Thursday scrim",
    status: "balanced",
    settings: SETTINGS,
    created_at: null,
    lobby_count: 1,
    lobbies: [lobbyRow()],
    roster_shape: OW_SHAPE,
    matches_count: 0,
    last_match_at: null,
    self_signup: "closed",
    self_role_edit: false,
    hero_ban_preset: null,
    hero_fearless: false,
    hero_ban_seconds: null,
    hero_pick_seconds: null,
    hero_free_order: false,
    hero_captains_only: false,
    team_formation: "balance",
    draft_pick_seconds: 60,
    general_voice_channel_id: null,
    players: [],
    ...overrides
  };
}

/** Lobby A as it stands by default, lobby B as the test describes it. */
function twoLobbies(second: Partial<CustomGameLobby>, overrides: Partial<CustomGame> = {}) {
  return game({ lobby_count: 2, lobbies: [lobbyRow(), lobbyRow({ lobby_index: 1, ...second })], ...overrides });
}

function player(memberId: number, overrides: Partial<CustomGamePlayer> = {}): CustomGamePlayer {
  return {
    id: memberId,
    workspace_member_id: memberId,
    player_id: null,
    display_name: null,
    display: { name: `#${memberId}`, tag: null, canonical: null, snapshot: null },
    identity: null,
    sort_order: memberId,
    participation: "pool",
    role_selection_mode: "all_ranked",
    is_flex: false,
    away: false,
    roles: null,
    ranks: {},
    rank_sources: {},
    author_ranks: {},
    ...overrides
  };
}

// Ranked: one ticked player without a ranked role holds every re-form.
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => player(index + 7, { ranks: { tank: 3000 } }));

function playedMap(mapId: number): CustomGameMatch {
  return {
    id: 12,
    teams: [],
    winner_slot: null,
    map_id: mapId,
    map_name: null,
    map_image_path: null,
    recorded_by: 9,
    recorded_at: null,
    points_per_win_applied: null,
    rank_change: null,
    lobby_index: 0,
    bans: [],
    picks: [],
    stats_match_id: null,
    log_state: null,
    match_search: null,
    match_search_error: null
  };
}

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

type PanelOptions = {
  canWrite?: boolean;
  lobbyIndex?: number;
  maps?: CatalogEntityRead[];
  mixMatches?: CustomGameMatch[];
  owner?: MixOwner;
  botLobby?: BotLobbyOptions;
  voiceMenu?: ReactNode;
  settingNextMap?: boolean;
};

const roots: Root[] = [];

async function mount(current: CustomGame, props: PanelOptions = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <PickupTeamsPanel
          canWrite={props.canWrite ?? true}
          game={current}
          lobby={current.lobbies[props.lobbyIndex ?? 0]}
          owner={props.owner ?? OW_OWNER}
          myMemberId={null}
          busy={{ ...IDLE, settingNextMap: props.settingNextMap ?? false }}
          mixMatches={props.mixMatches ?? []}
          maps={props.maps ?? []}
          botLobby={props.botLobby ?? null}
          voiceMenu={props.voiceMenu}
          {...handlers}
        />
      </NextIntlClientProvider>
    );
    await tick();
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

/** By accessible name: the visible label for text buttons, `aria-label` for the icon-only tools. */
function buttons(scope: ParentNode, name: string) {
  return [...scope.querySelectorAll("button")].filter(
    (node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === name
  );
}
const byName = (scope: ParentNode, name: string) => buttons(scope, name).at(0) ?? null;

/** A tab switches on the press, not on the click. */
async function openTab(name: string) {
  const tab = byName(document, name);
  if (!tab) throw new Error(`Expected a tab named ${name}`);
  await act(async () => {
    tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await tick();
  });
}

/** Opens the card's `⋯` and returns its items by text. */
async function menuOf(scope: ParentNode) {
  await click(byName(scope, "More lobby actions"));
  return new Map(
    [...document.querySelectorAll('[role="menuitem"]')].map((node) => [node.textContent?.trim() ?? "", node])
  );
}

const dialogText = () => document.querySelector('[role="alertdialog"]')?.textContent ?? null;

/** One side of one row group of the table, by the name a screen reader gives it. */
function side(scope: ParentNode, label: string) {
  return scope.querySelector(`ul[aria-label="${label}"]`);
}

const roomHref = (scope: ParentNode) =>
  [...scope.querySelectorAll("a")].find((node) => node.textContent?.trim() === "Room")?.getAttribute("href");

const pagerLabel = (scope: ParentNode) => scope.querySelector('[role="status"]')?.textContent?.trim();

// React tracks the input's own `value` setter, so the prototype's one is what it sees as typing.
const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

async function typeInto(scope: ParentNode, label: string, value: string) {
  const field = scope.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!field) throw new Error(`Expected a field named ${label}`);
  await act(async () => {
    nativeValueSetter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  for (const spy of Object.values(handlers)) spy.mockClear();
  captureSpies.capture.mockClear();
  notifySpies.success.mockClear();
  notifySpies.error.mockClear();
  captureSpies.capturing = false;
  dnd.useDraggable.mockClear();
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
});

const draggable = () => dnd.useDraggable.mock.calls.map(([options]) => !options.disabled);

/** Picks a seat up and names the seats that take it. */
function targetsOf(uuid: string) {
  const data = dnd.useDraggable.mock.calls.findLast(([options]) => options.id === uuid)?.[0].data;
  dnd.useDroppable.mockClear();
  act(() => dnd.grab?.({ active: { data: { current: data } } }));
  return new Set(dnd.useDroppable.mock.calls.filter(([options]) => !options.disabled).map(([options]) => options.id));
}

describe("the table", () => {
  it("seats both teams from the stored balance, each player at the rating of the seat they got", async () => {
    const scope = await mount(game());

    expect(side(scope, "Team 1, Tank")?.textContent).toContain("karin");
    expect(side(scope, "Team 1, Tank")?.textContent).toContain("2900");
    expect(side(scope, "Team 1, Damage")?.textContent).toContain("DemonDimon");
    expect(side(scope, "Team 2, Support")?.textContent).toContain("Tolgrn");
    expect(side(scope, "Team 2, Support")?.textContent).toContain("3450");
  });

  it("keeps both teams on screen before the match, through the bans, live and once the mix is closed", async () => {
    for (const [state, status] of [
      [{}, "balanced"],
      [PREGAME, "balanced"],
      [LIVE, "balanced"],
      [{}, "completed"]
    ] as const) {
      const scope = await mount(game({ status, lobbies: [lobbyRow(state)] }), { canWrite: false });
      for (const name of ["karin", "DemonDimon", "Tolgrn"]) expect(scope.textContent).toContain(name);
    }
  });

  it("shows the option the lobby has selected, clamped when the result got shorter", async () => {
    const third = await mount(game({ lobbies: [lobbyRow({ selected_variant_index: 2 })] }));
    expect(pagerLabel(third)).toBe("Option 3 of 3");
    expect(side(third, "Team 1, Damage")?.textContent).toContain("karin");
    expect(side(third, "Team 1, Damage")?.textContent).toContain("3100");

    const shorter = await mount(
      game({ lobbies: [lobbyRow({ selected_variant_index: 7, balance_result: balance([variant()]) })] })
    );
    expect(pagerLabel(shorter)).toBeUndefined();
    expect(side(shorter, "Team 1, Tank")?.textContent).toContain("karin");
  });

  it("shows the format's free seats before there are teams", async () => {
    const scope = await mount(game({ lobbies: [lobbyRow(EMPTY)] }));

    for (const team of ["Team 1", "Team 2"]) {
      expect(side(scope, `${team}, Tank`)?.children).toHaveLength(1);
      expect(side(scope, `${team}, Damage`)?.children).toHaveLength(2);
      expect(side(scope, `${team}, Support`)?.children).toHaveLength(2);
    }
  });

  it("pairs opponents by lane when the balance has lanes, and leaves out nobody the lanes forgot", async () => {
    // Lane 1 is karin against Tolgrn; DemonDimon is in no lane, as after a hand swap.
    const lanes = { annotations: { lane_matchup: { teams: [[["7"]], [["9"]]] } } };
    const scope = await mount(
      game({ lobbies: [lobbyRow({ balance_result: balance([variant(["7", "8"], lanes)]) })] })
    );

    expect(side(scope, "Team 1, Lane 1")?.textContent).toContain("karin");
    expect(side(scope, "Team 2, Lane 1")?.textContent).toContain("Tolgrn");
    expect(side(scope, "Team 1")?.textContent).toContain("DemonDimon");
    expect(side(scope, "Team 1, Tank")).toBeNull();
  });

  it("seats every player of a League balance: five positions per team, no Overwatch role needed", async () => {
    const names = ["Zed", "Lee", "Ahri", "Jinx", "Lulu", "Kai", "Sona", "Vi", "Syn", "Ryze"];
    const positions = ["top", "jungle", "mid", "bot", "support"];
    const rosterOf = (offset: number) =>
      Object.fromEntries(positions.map((position, index) => [position, [String(offset + index + 1)]]));
    const league = {
      players: Object.fromEntries(
        names.map((name, index) => [String(index + 1), { name, ratings: { [positions[index % 5]]: 2000 + index } }])
      ),
      variants: [{ teams: [{ id: 1, roster: rosterOf(0) }, { id: 2, roster: rosterOf(5) }], statistics: {} }]
    };
    const scope = await mount(game({ lobbies: [lobbyRow({ balance_result: league })] }), { owner: LOL_OWNER });

    expect(scope.querySelectorAll("li")).toHaveLength(10);
    for (const name of names) expect(scope.textContent).toContain(name);
  });

  it("names no role in a one-role game", async () => {
    const deadlock = {
      players: {
        "7": { name: "karin", ratings: { agent: 2900 } },
        "8": { name: "Egor", ratings: { agent: 3100 } }
      },
      variants: [
        { teams: [{ id: 1, roster: { agent: ["7"] } }, { id: 2, roster: { agent: ["8"] } }], statistics: {} }
      ]
    };
    const scope = await mount(game({ lobbies: [lobbyRow({ balance_result: deadlock })] }), {
      owner: DEADLOCK_OWNER
    });

    expect(side(scope, "Team 1")?.textContent).toContain("karin");
    expect(side(scope, "Team 2")?.textContent).toContain("Egor");
    expect(scope.querySelector('[role="img"]')).toBeNull();
  });

  it("marks the one player seated off their first-choice role", async () => {
    const scope = await mount(game());

    expect(scope.querySelectorAll("[data-off-role]")).toHaveLength(1);
    const role = side(scope, "Team 1, Damage")?.querySelector("[data-off-role]")?.closest('[role="img"]');
    expect(role?.getAttribute("aria-label")).toBe("Damage · Off-role");
  });

  it("crowns each team's captain and lets the host hand the crown to another seat", async () => {
    const captained = variant();
    const teams = captained.teams.map((team, index) => ({ ...team, captain_member_id: index === 0 ? 8 : 9 }));
    const scope = await mount(
      game({ lobbies: [lobbyRow({ balance_result: balance([{ ...captained, teams }]) })] })
    );

    expect(side(scope, "Team 1, Damage")?.querySelector('[aria-label="Captain"]')).not.toBeNull();
    expect(side(scope, "Team 2, Support")?.querySelector('[aria-label="Captain"]')).not.toBeNull();
    // Only karin wears no crown yet.
    expect(buttons(scope, "Make captain")).toHaveLength(1);
    await click(byName(scope, "Make captain"));
    expect(handlers.onMakeCaptain).toHaveBeenCalledWith(7);
  });

  it("opens a player's sheet from their name for a host, not for a viewer", async () => {
    const current = game({ players: [player(7)] });
    const host = await mount(current);
    await click(byName(host, "Advanced settings for karin"));
    expect(handlers.onOpenPlayer).toHaveBeenCalledWith(7);

    const viewer = await mount(current, { canWrite: false });
    expect(byName(viewer, "Advanced settings for karin")).toBeNull();
  });

  it("keeps the name of a seated player who left the mix, with no sheet to open", async () => {
    const scope = await mount(game({ players: [player(7)] }));

    expect(side(scope, "Team 1, Damage")?.textContent).toContain("DemonDimon");
    expect(byName(scope, "Advanced settings for DemonDimon")).toBeNull();
  });

  it("swaps two seats of the option on screen when one is dropped on the other", async () => {
    await mount(game({ lobbies: [lobbyRow({ selected_variant_index: 1 })] }));
    expect(draggable()).not.toContain(false);

    act(() => dnd.drop?.({ active: { id: "7" }, over: { id: "7" } }));
    act(() => dnd.drop?.({ active: { id: "7" }, over: null }));
    expect(handlers.onSwapSeats).not.toHaveBeenCalled();

    act(() => dnd.drop?.({ active: { id: "7" }, over: { id: "9" } }));
    expect(handlers.onSwapSeats).toHaveBeenCalledWith(1, "7", "9");
  });
});

describe("where a dragged seat can land", () => {
  const TEAMS = [["1", "2", "3", "4"], ["5", "6", "7", "8"]];
  const mountDeadlock = (annotations?: unknown) => {
    const balanceResult = {
      players: Object.fromEntries(TEAMS.flat().map((id) => [id, { name: `P${id}`, ratings: { agent: 2000 } }])),
      variants: [{ teams: TEAMS.map((agent, id) => ({ id, roster: { agent } })), statistics: {}, annotations }]
    };
    return mount(game({ lobbies: [lobbyRow({ balance_result: balanceResult })] }), { owner: DEADLOCK_OWNER });
  };

  it("takes a teammate of another lane or any opponent, not the lane's own partner, and swaps once", async () => {
    await mountDeadlock({ lane_matchup: { manual: true, teams: [[["1", "2"], ["3", "4"]], [["5", "6"], ["7", "8"]]] } });

    expect(targetsOf("1")).toEqual(new Set(["3", "4", "5", "6", "7", "8"]));

    act(() => dnd.drop?.({ active: { id: "1" }, over: { id: "3" } }));
    expect(handlers.onSwapSeats).toHaveBeenCalledOnce();
    expect(handlers.onSwapSeats).toHaveBeenCalledWith(0, "1", "3");
  });

  it("gives a finger a grip on a board with lanes only, and keeps it off the shared picture", async () => {
    const lanes = { lane_matchup: { teams: [[["1", "2"], ["3", "4"]], [["5", "6"], ["7", "8"]]] } };
    const grips = (scope: ParentNode) => scope.querySelectorAll(".lucide-grip-vertical").length;
    expect(grips(await mountDeadlock(lanes))).toBe(8);
    expect(grips(await mountDeadlock())).toBe(0);
    captureSpies.capturing = true;
    expect(grips(await mountDeadlock(lanes))).toBe(0);
  });

  it("takes only opponents when the option has no lanes", async () => {
    await mountDeadlock();
    expect(targetsOf("1")).toEqual(new Set(["5", "6", "7", "8"]));
  });

  it("takes no seat of another role", async () => {
    // karin on tank against Tolgrn on support, DemonDimon beside her on damage.
    await mount(game());
    expect(targetsOf("7")).toEqual(new Set());
  });
});

describe("team names", () => {
  it("renames lobby B's teams at their global indices, not at 0 and 1", async () => {
    const scope = await mount(twoLobbies({}), { lobbyIndex: 1 });

    await click(buttons(scope, "Edit team name")[1]);
    await typeInto(scope, "team name", "Ravens");
    await click(byName(scope, "Save team name"));

    expect(handlers.onRenameTeam).toHaveBeenCalledWith(3, "Ravens");
  });

  it("reads a lobby its own saved names, on the table and on the result buttons", async () => {
    const scope = await mount(
      twoLobbies(LIVE, { settings: { ...SETTINGS, team_names: { "0": "Wolves", "2": "Ravens" } } }),
      { lobbyIndex: 1 }
    );

    expect(side(scope, "Ravens, Tank")).not.toBeNull();
    expect(byName(scope, "Ravens win")).not.toBeNull();
    expect(byName(scope, "Team 2 win")).not.toBeNull();
    expect(scope.textContent).not.toContain("Wolves");
  });
});

describe("forming teams", () => {
  it("leaves the first teams of a one-lobby mix to the people card, and rebuilds them from its own", async () => {
    const empty = await mount(game({ players: people(10), lobbies: [lobbyRow(EMPTY)] }));
    expect(byName(empty, "Rebuild")).toBeNull();
    expect(byName(empty, "Build lobby A")).toBeNull();

    const formed = await mount(game({ players: people(10) }));
    await click(byName(formed, "Rebuild"));
    expect(handlers.onBalance).toHaveBeenCalledTimes(1);
  });

  it("holds every way to re-form while a ticked player has no ranked role, and says so", async () => {
    const drafting = (unranked: CustomGamePlayer) =>
      twoLobbies({}, { team_formation: "draft", players: [...people(10), unranked] });

    const single = await mount(game({ players: [...people(10), player(40)] }));
    expect(byName(single, "Rebuild")?.disabled).toBe(true);
    expect(byName(single, "Rebuild")?.title).toBe("No ranked role: 1");

    const held = await mount(drafting(player(40)), { lobbyIndex: 1 });
    expect(byName(held, "New draft")?.disabled).toBe(true);
    expect((await menuOf(held)).get("Build with balancer")?.getAttribute("aria-disabled")).toBe("true");

    const benched = await mount(drafting(player(40, { participation: "benched" })), { lobbyIndex: 1 });
    expect(byName(benched, "New draft")?.disabled).toBe(false);
  });

  it("rebuilds one lobby of several at once when its last lineup was recorded", async () => {
    const scope = await mount(twoLobbies({}, { players: people(10) }), { lobbyIndex: 1 });

    await click(byName(scope, "Rebuild"));

    expect(handlers.onBalance).toHaveBeenCalledTimes(1);
    expect(dialogText()).toBeNull();
  });

  it("asks before rebuilding over a lineup nobody recorded", async () => {
    const scope = await mount(twoLobbies({ lineup_recorded: false }, { players: people(10) }), { lobbyIndex: 1 });

    await click(byName(scope, "Rebuild"));
    expect(handlers.onBalance).not.toHaveBeenCalled();
    expect(dialogText()).toContain("has not been recorded");

    await click(byName(document, "Rebuild anyway"));
    expect(handlers.onBalance).toHaveBeenCalledTimes(1);
  });

  it("holds Rebuild while too few can play here, and says how many there are", async () => {
    // Ten in the lineup, but one plays in lobby A and one is pinned to it.
    const players = [...people(8), player(20, { current_lobby: 0 }), player(21, { lobby_pin: 0 })];
    const scope = await mount(twoLobbies({}, { players }), { lobbyIndex: 1 });

    expect(byName(scope, "Rebuild")?.disabled).toBe(true);
    expect(byName(scope, "Rebuild")?.title).toBe("8 of 10 players");
  });

  it("offers to build an empty lobby only once enough people can fill it", async () => {
    const short = await mount(twoLobbies(EMPTY, { players: people(9) }), { lobbyIndex: 1 });
    expect(byName(short, "Build lobby B")).toBeNull();

    const enough = await mount(twoLobbies(EMPTY, { players: people(10) }), { lobbyIndex: 1 });
    await click(byName(enough, "Build lobby B"));
    expect(handlers.onBalance).toHaveBeenCalledTimes(1);
  });

  it("forms by captain draft in a draft mix, with the balancer still in the menu", async () => {
    const drafting = { team_formation: "draft", players: people(10) } as const;
    const empty = await mount(twoLobbies(EMPTY, drafting), { lobbyIndex: 1 });
    await click(byName(empty, "Draft lobby B"));
    expect(handlers.onDraft).toHaveBeenCalledTimes(1);

    const again = await mount(twoLobbies({ lineup_recorded: false }, drafting), { lobbyIndex: 1 });
    await click(byName(again, "New draft"));
    expect(dialogText()).toContain("Draft this lobby again?");
    await click(byName(document, "Draft anyway"));
    expect(handlers.onDraft).toHaveBeenCalledTimes(2);
    expect(handlers.onBalance).not.toHaveBeenCalled();

    await click((await menuOf(again)).get("Build with balancer"));
    expect(dialogText()).toContain("Rebuild this lobby?");
    await click(byName(document, "Rebuild anyway"));
    expect(handlers.onBalance).toHaveBeenCalledTimes(1);
  });

  it("points a drafting lobby at its room instead of a table", async () => {
    for (const state of ["draft_setup", "draft_live"] as const) {
      const scope = await mount(twoLobbies({ state, draft_session_id: 77 }, { players: people(10) }), {
        lobbyIndex: 1,
        maps: MAPS
      });

      expect(scope.textContent).toContain("Captains are drafting in the room");
      expect(roomHref(scope)).toBe("/balancer/mix/3/lobby/B");
      expect(scope.textContent).not.toContain("karin");
      expect(byName(scope, "Rebuild")).toBeNull();
      expect(byName(scope, "Start match")).toBeNull();
    }
  });

  it("lists who this lobby's draft holds: a host opens their sheet, a viewer only reads", async () => {
    // #22 plays in lobby A and #23 waits for a seat; the draft of B holds the other two, in order of arrival.
    const players = [
      player(21, { current_lobby: 1, sort_order: 2 }),
      player(20, { current_lobby: 1, sort_order: 1 }),
      player(22, { current_lobby: 0 }),
      player(23)
    ];
    const current = twoLobbies({ state: "draft_live", draft_session_id: 77 }, { players });
    const held = (scope: ParentNode) =>
      [...(side(scope, "Players in the pool")?.children ?? [])].map((row) => /#\d+/.exec(row.textContent ?? "")?.[0]);

    const host = await mount(current, { lobbyIndex: 1 });
    expect(held(host)).toEqual(["#20", "#21"]);
    await click(byName(host, "Advanced settings for #21"));
    expect(handlers.onOpenPlayer).toHaveBeenCalledWith(21);

    const viewer = await mount(current, { lobbyIndex: 1, canWrite: false });
    expect(held(viewer)).toEqual(["#20", "#21"]);
    expect(side(viewer, "Players in the pool")?.querySelector("button:not(:disabled)")).toBeNull();
  });
});

describe("weighing the options", () => {
  it("reports a pager move instead of keeping its own index", async () => {
    const scope = await mount(game());

    expect(pagerLabel(scope)).toBe("Option 1 of 3");
    expect(byName(scope, "Previous balance option")?.disabled).toBe(true);
    await click(byName(scope, "Next balance option"));

    expect(handlers.onVariantIndexChange).toHaveBeenCalledWith(1);
  });

  it("says how far apart the teams are and who plays off-role, and why it could not be helped", async () => {
    const statistics = { max_total_rating_gap: 149.6, off_role_count: 2, off_role_above_minimum: 0 };
    const forced = await mount(
      game({
        lobbies: [
          lobbyRow({
            balance_result: balance([variant(["7", "8"], { statistics })], { structural_min_off_role: 2 })
          })
        ]
      })
    );
    expect(forced.textContent).toContain("gap 150, off-role 2");
    const title = (scope: ParentNode) =>
      [...scope.querySelectorAll("[title]")].find((node) => node.textContent === "off-role 2")?.getAttribute("title");
    expect(title(forced)).toContain("2 of them are forced");
    expect(title(forced)).toContain("cannot be seated any more comfortably");

    const avoidable = await mount(
      game({
        lobbies: [
          lobbyRow({
            balance_result: balance(
              [variant(["7", "8"], { statistics: { ...statistics, off_role_above_minimum: 1 } })],
              { structural_min_off_role: 1 }
            )
          })
        ]
      })
    );
    expect(title(avoidable)).toContain("1 of them are forced");
    expect(title(avoidable)).not.toContain("cannot be seated any more comfortably");
  });

  it("mentions no off-role when everybody is on theirs", async () => {
    const statistics = { max_total_rating_gap: 40, off_role_count: 0 };
    const scope = await mount(
      game({ lobbies: [lobbyRow({ balance_result: balance([variant(["7", "8"], { statistics })]) })] })
    );

    expect(scope.textContent).toContain("gap 40");
    expect(scope.textContent).not.toContain("off-role");
  });
});

describe("the next map", () => {
  it("rolls inside one mode from the panel, and the card's roll stays across all of them", async () => {
    // Always the first bucket: across all modes that is Control, never the Hybrid tab left open.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const scope = await mount(game(), { maps: MAPS });

    await click(byName(scope, "Pick a map"));
    await click(byName(document, "Random Hybrid"));
    await click(byName(scope, "Pick a map"));
    await openTab("Hybrid");
    expect(byName(document, "Ilios")).toBeNull();
    await click(byName(scope, "Roll"));
    random.mockRestore();

    expect(handlers.onNextMapChange.mock.calls).toEqual([[5], [6]]);
  });

  it("rolls past a map another lobby played while the mode still has an unplayed one, and marks it", async () => {
    // Always the first map of the pool: without lobby A's history that is Ilios.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const scope = await mount(twoLobbies({}), { lobbyIndex: 1, maps: MAPS, mixMatches: [playedMap(6)] });

    await click(byName(scope, "Pick a map"));
    expect(byName(document, "IliosPlayed")).not.toBeNull();
    expect(byName(document, "Busan")).not.toBeNull();
    await click(byName(document, "Random Control"));
    random.mockRestore();

    expect(handlers.onNextMapChange).toHaveBeenCalledWith(7);
  });

  it("lets the host pick a map by hand, one outside the pool too, and take it back", async () => {
    const maps = [...MAPS, catalogMap(8, HYBRID, { name: "Hanamura", attrs: { in_competitive: false } })];
    const scope = await mount(game({ lobbies: [lobbyRow({ next_map_id: 7 })] }), { maps });

    await click(byName(scope, "Pick a map"));
    expect(byName(document, "Busan")?.getAttribute("aria-pressed")).toBe("true");
    expect(byName(document, "Hanamura")).toBeNull();
    await click(byName(document, "Ilios"));
    expect(byName(document, "Ilios")).toBeNull();

    await click(byName(scope, "Pick a map"));
    await openTab("Other");
    await click(byName(document, "Hanamura"));

    await click(byName(scope, "Pick a map"));
    await click(byName(document, "Clear the map"));

    expect(handlers.onNextMapChange.mock.calls).toEqual([[6], [8], [null]]);
  });

  it("takes no second map while the first is being saved", async () => {
    const scope = await mount(game(), { maps: MAPS, settingNextMap: true });

    expect(byName(scope, "Roll")).toHaveProperty("disabled", true);
    expect(byName(scope, "Pick a map")).toHaveProperty("disabled", true);
  });

  it("offers a game without modes its maps alone", async () => {
    const maps = [CONTROL, HYBRID].map((mode, index) =>
      catalogMap(index + 1, mode, { name: `Rift ${index}`, parent: null, parent_id: null })
    );
    const scope = await mount(game(), { maps });

    await click(byName(scope, "Pick a map"));
    expect(document.querySelector('[role="tab"]')).toBeNull();
    await click(byName(document, "Rift 1"));

    expect(handlers.onNextMapChange).toHaveBeenCalledWith(2);
  });

  it("is only a name to a viewer and in a started match", async () => {
    const viewer = await mount(game({ lobbies: [lobbyRow({ next_map_id: 6 })] }), { maps: MAPS, canWrite: false });
    const live = await mount(game({ lobbies: [lobbyRow({ next_map_id: 6, ...LIVE })] }), { maps: MAPS });

    for (const scope of [viewer, live]) {
      expect(scope.textContent).toContain("Map · Control");
      expect(scope.textContent).toContain("Ilios");
      expect(byName(scope, "Pick a map")).toBeNull();
      expect(byName(scope, "Another map")).toBeNull();
    }
  });

  it("says nothing is rolled yet to a host, and nothing at all to a viewer", async () => {
    const host = await mount(game(), { maps: MAPS });
    expect(host.textContent).toContain("Not rolled yet");

    const viewer = await mount(game(), { maps: MAPS, canWrite: false });
    expect(viewer.textContent).not.toContain("Not rolled yet");
  });

  it("goes unsaid in a game with one competitive map", async () => {
    const maps = [MAPS[0], catalogMap(6, CONTROL, { name: "Ilios", attrs: { in_competitive: false } })];
    const scope = await mount(game({ lobbies: [lobbyRow({ next_map_id: 5 })] }), { maps });

    expect(scope.textContent).not.toContain("King's Row");
    expect(byName(scope, "Pick a map")).toBeNull();
    expect(byName(scope, "Another map")).toBeNull();
  });
});

describe("starting the match", () => {
  it("starts a ready lobby at once, which offers no result yet", async () => {
    const scope = await mount(game());

    expect(byName(scope, "Draw")).toBeNull();
    await click(byName(scope, "Start match"));

    expect(handlers.onStartMatch).toHaveBeenCalledWith(false);
  });

  it("names the away player still seated, and starts once confirmed", async () => {
    const scope = await mount(game({ players: [player(8, { away: true }), player(30, { away: true })] }));
    expect(side(scope, "Team 1, Damage")?.textContent).toContain("Away");

    await click(byName(scope, "Start match"));
    expect(handlers.onStartMatch).not.toHaveBeenCalled();
    expect(dialogText()).toContain("away: DemonDimon.");

    await click(byName(document, "Start anyway"));
    expect(handlers.onStartMatch).toHaveBeenCalledWith(false);
  });

  it("says who bans first and lets the host swap it", async () => {
    const scope = await mount(game({ lobbies: [lobbyRow({ opener_index: 1 })] }));

    await click(byName(scope, "Start match"));
    expect(dialogText()).toContain("Team 2 bans first");
    await click(document.querySelector('[role="switch"]'));
    expect(dialogText()).toContain("Team 1 bans first");
    await click(byName(document, "Start"));

    expect(handlers.onStartMatch).toHaveBeenCalledWith(true);
  });

  it("tells a viewer of a ready lobby that the host starts soon, and gives them nothing to press", async () => {
    const scope = await mount(twoLobbies({}, { players: people(10) }), { lobbyIndex: 1, canWrite: false });

    expect(scope.textContent).toContain("The host starts the match soon");
    for (const name of ["Start match", "Rebuild", "Next balance option", "Edit team name", "Make captain"]) {
      expect(byName(scope, name)).toBeNull();
    }
    expect(draggable()).not.toContain(true);
  });

  it("shows a closed mix its last teams with no stage and nothing to wait for", async () => {
    const scope = await mount(game({ status: "completed" }), { canWrite: false });

    expect(scope.textContent).toContain("karin");
    expect(scope.textContent).not.toContain("Ready");
    expect(scope.textContent).not.toContain("The host starts the match soon");
  });
});

describe("a started match", () => {
  it("records the winner for the lobby on the card", async () => {
    const scope = await mount(twoLobbies(LIVE), { lobbyIndex: 1 });

    await click(byName(scope, "Team 1 win"));
    await click(byName(scope, "Team 2 win"));
    await click(byName(scope, "Draw"));

    expect(handlers.onRecordOutcome.mock.calls.map(([input]) => input)).toEqual([
      { outcome: { winner: 1 }, lobbyIndex: 1 },
      { outcome: { winner: 2 }, lobbyIndex: 1 },
      { outcome: { winner: null }, lobbyIndex: 1 }
    ]);
  });

  it("says what the result is worth to whoever records it, and to nobody else", async () => {
    const live = game({ settings: { ...SETTINGS, points_per_win: 25 }, lobbies: [lobbyRow(LIVE)] });
    const scope = await mount(live);

    expect(scope.textContent?.replaceAll("\u00a0", " ")).toContain("Per match: winners +25, losers −25");
    expect(byName(scope, "Change")).not.toBeNull();
    expect(byName(scope, "Team 1 win")).not.toBeNull();

    expect((await mount(live, { canWrite: false })).textContent).not.toContain("Per match");
  });

  it("freezes the lineup from the bans to the result", async () => {
    for (const state of [PREGAME, LIVE]) {
      dnd.useDraggable.mockClear();
      const scope = await mount(twoLobbies(state, { players: people(10) }), { lobbyIndex: 1 });

      for (const name of ["Rebuild", "Next balance option", "Start match", "Make captain"]) {
        expect(byName(scope, name)).toBeNull();
      }
      expect(draggable()).toEqual([false, false, false]);
    }
  });

  it("says the bans are on in the room, with no result to record yet", async () => {
    const scope = await mount(game({ lobbies: [lobbyRow(PREGAME)] }));

    expect(scope.textContent).toContain("Hero bans and picks are on in the room");
    expect(roomHref(scope)).toBe("/balancer/mix/3/lobby/A");
    expect(byName(scope, "Draw")).toBeNull();
  });

  it.each([
    ["pregame", PREGAME, "Hero bans and picks are on in the room"],
    ["live", LIVE, "The lineup is frozen while the match is on"]
  ] as const)("cancels a %s match from the card, only after the host confirms", async (_, state, line) => {
    const scope = await mount(game({ lobbies: [lobbyRow(state)] }));
    expect(scope.textContent).toContain(line);

    await click(byName(scope, "Cancel match"));
    expect(dialogText()).not.toBeNull();
    expect(handlers.onCancelMatch).not.toHaveBeenCalled();

    await click(byName(document, "Yes, cancel the match"));
    expect(handlers.onCancelMatch).toHaveBeenCalledTimes(1);
  });

  it("gives a viewer neither the result nor the cancel", async () => {
    for (const state of [PREGAME, LIVE]) {
      const scope = await mount(game({ lobbies: [lobbyRow(state)] }), { canWrite: false });

      for (const name of ["Team 1 win", "Draw", "Cancel match"]) expect(byName(scope, name)).toBeNull();
    }
  });

  it("offers the bot lobby only while the match is live", async () => {
    const onCreate = vi.fn();
    const botLobby = {
      regions: ["europe"],
      defaultRegion: "europe",
      rememberedRegion: null,
      creating: false,
      onCreate
    };
    const ready = await mount(game(), { botLobby });
    expect(byName(ready, "Create lobby via bot")).toBeNull();

    const live = await mount(game({ lobbies: [lobbyRow(LIVE)] }), { botLobby });
    await click(byName(live, "Create lobby via bot"));
    expect(onCreate).toHaveBeenCalledWith("europe");
  });
});

describe("the card's menu", () => {
  it("posts the option on screen, once the community has a channel", async () => {
    const without = await mount(game());
    expect((await menuOf(without)).has("Post to Discord")).toBe(false);

    const scope = await mount(
      game({ settings: WITH_CHANNEL, lobbies: [lobbyRow({ selected_variant_index: 1 })] })
    );
    await click((await menuOf(scope)).get("Post to Discord"));
    expect(handlers.onPostToDiscord).toHaveBeenCalledWith(1);
  });

  it("leaves a viewer only what copies the teams", async () => {
    const scope = await mount(game({ settings: WITH_CHANNEL }), { canWrite: false });

    const menu = await menuOf(scope);
    expect([...menu.keys()]).toEqual(["Copy image", "Copy handles"]);
    await click(menu.get("Copy image"));
    expect(captureSpies.capture).toHaveBeenCalledTimes(1);
  });

  it("copies this lobby's handles a line each, falling back to the seat's name", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const identity = { handle: "karin#2100" } as CustomGamePlayer["identity"];
    // Tolgrn has left the mix, DemonDimon has no handle, and #30 sits at no table.
    const players = [player(7, { identity }), player(8), player(30)];
    const scope = await mount(game({ players }), { canWrite: false });

    await click((await menuOf(scope)).get("Copy handles"));

    expect(writeText).toHaveBeenCalledWith("karin#2100\nDemonDimon\nTolgrn");
    expect(notifySpies.success).toHaveBeenCalledWith("Copied 3 handles");
    writeText.mockRestore();
  });

  it("has nothing to copy before there are teams, and no menu when that leaves it empty", async () => {
    const single = await mount(game({ lobbies: [lobbyRow(EMPTY)] }));
    expect(byName(single, "More lobby actions")).toBeNull();

    const drafting = await mount(twoLobbies(EMPTY, { team_formation: "draft", players: people(10) }), {
      lobbyIndex: 1
    });
    expect([...(await menuOf(drafting)).keys()]).toEqual(["Build with balancer"]);
  });

  it("keeps the voice menu within reach in every state", async () => {
    for (const state of [EMPTY, {}, PREGAME, LIVE, { state: "draft_live", draft_session_id: 77 } as const]) {
      const scope = await mount(game({ lobbies: [lobbyRow(state)] }), {
        voiceMenu: <button type="button">Voice</button>
      });
      expect(byName(scope, "Voice")).not.toBeNull();
    }
  });

});

describe("the lobby code", () => {
  it("lets a host type a missing code straight on the card, even while the match is live", async () => {
    const scope = await mount(game({ lobbies: [lobbyRow(LIVE)] }));
    const field = () => scope.querySelector<HTMLInputElement>('input[aria-label="Lobby code"]');

    await click(byName(scope, "Add the lobby code"));
    expect(document.activeElement).toBe(field());
    await click(byName(scope, "Cancel Lobby code edit"));
    expect(field()).toBeNull();
    expect(handlers.onLobbyCodeChange).not.toHaveBeenCalled();

    await click(byName(scope, "Add the lobby code"));
    await typeInto(scope, "Lobby code", " ABC123 ");
    await click(byName(scope, "Save Lobby code"));
    expect(handlers.onLobbyCodeChange.mock.calls).toEqual([["ABC123"]]);
  });
});

describe("the screenshot", () => {
  it("keeps the teams, the map and the code, and drops every control over them", async () => {
    captureSpies.capturing = true;
    const scope = await mount(game({ players: [player(7)], lobbies: [lobbyRow({ next_map_id: 5, lobby_code: "ABC123" })] }), {
      maps: MAPS
    });
    const picture = scope.querySelector('[data-testid="teams-capture"]');
    if (!picture) throw new Error("Expected the captured block");

    for (const text of ["Team 1", "Team 2", "karin", "Tolgrn", "King's Row", "ABC123"]) {
      expect(picture.textContent).toContain(text);
    }
    for (const name of [
      "Edit team name",
      "Advanced settings for karin",
      "Make captain",
      "Pick a map",
      "Another map",
      "Copy lobby code",
      "Edit Lobby code",
      "Start match"
    ]) {
      expect(byName(picture, name)).toBeNull();
    }
  });
});
