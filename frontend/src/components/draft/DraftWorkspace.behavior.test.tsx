// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";

import type { DraftGating } from "@/lib/draft/logic";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { DraftBoard, DraftPick, DraftPlayer, DraftTeam } from "@/types/draft.types";
import type { DraftMutations } from "@/hooks/useDraftData";
import type { DraftOwner } from "./DraftBoard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next-intl", () => {
  // One function for every render, as the library's is: effects depend on it.
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
    { has: () => false }
  );
  return { useLocale: () => "en", useTranslations: () => t };
});
vi.mock("@/lib/datetime/client", () => ({
  useFormatter: () => ({
    dateTime: () => "",
    number: (value: number) => String(value),
    relativeTime: () => ""
  })
}));

// A captain's list and fit scores stay on their way: the seats read the same without them.
vi.mock("@/services/draft.service", () => ({
  default: { getTeamQueue: () => new Promise(() => {}), getTeamFit: () => new Promise(() => {}) }
}));

const playedSubRoles = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/usePlayerSubRoles", () => ({ usePlayerSubRoles: playedSubRoles }));

// Dynamic, not static: `mock.module` only applies to modules imported after it
// runs, and the whole tree calls `useTranslations` at render time.
const { DraftWorkspace } = await import("./DraftWorkspace");

const team = (id: number, position: number): DraftTeam => ({
  id,
  session_id: 1,
  captain_user_id: null,
  captain_auth_user_id: id * 100,
  name: `Team ${id}`,
  draft_position: position,
  exported_team_id: null
});

const player = (id: number, overrides: Partial<DraftPlayer> = {}): DraftPlayer => ({
  id,
  session_id: 1,
  registration_id: id * 10,
  user_id: null,
  identity: { provider: "battlenet", handle: `P${id}#1` }, display: { name: `P${id}`, tag: "#1", canonical: null, snapshot: null },
  primary_role: { dimension: "player_role", role: "support" },
  is_flex: false,
  effective_rank: 3000,
  status: "available",
  is_captain: false,
  drafted_by_team_id: null,
  secondary_roles: [{ dimension: "player_role", role: "damage" }],
  role_ranks: { support: 3000, damage: 2800 },
  role_sources: {},
  role_top_characters: {},
  role_sub_roles: {},
  notes: null,
  custom_fields: [],
  version: 1,
  ...overrides
});

const onClockPick: DraftPick = {
  id: 1,
  session_id: 1,
  overall_no: 1,
  round_no: 1,
  pick_in_round: 1,
  draft_team_id: 10,
  target_role: null,
  target_rank_value: null,
  status: "on_clock",
  picked_player_id: null,
  picked_by_user_id: null,
  is_autopick: false,
  is_admin_override: false,
  clock_started_at: null,
  clock_expires_at: null,
  overtime_started_at: null,
  version: 2
};

function board(overrides: Partial<DraftBoard> = {}, session: Partial<DraftBoard["session"]> = {}): DraftBoard {
  return {
    session: {
      id: 1,
      tournament_id: 5,
      custom_game_id: null,
      lobby_index: null,
      workspace_id: 2,
      discipline: "overwatch",
      status: "live",
      blocked_reason: null,
      format: "snake",
      rounds: 2,
      pick_time_seconds: 45,
      overtime_seconds: 15,
      roster_shape: {
        slots: { tank: 1, damage: 2, support: 2 },
        team_size: 5,
        flex_slots: 0,
        has_role_slots: true,
        draft_rounds: 4,
        source: "tournament"
      },
      current_pick_id: 1,
      pool_source: "manual",
      source_balance_id: null,
      autopick_strategy: "best_fit",
      allow_admin_override: true,
      exported_at: null,
      export_status: null,
      settings_json: {},
      version: 0,
      created_at: null,
      ...session
    },
    teams: [team(10, 1), team(11, 2)],
    picks: [onClockPick, { ...onClockPick, id: 2, overall_no: 2, pick_in_round: 2, draft_team_id: 11, status: "upcoming" }],
    players: [player(50), player(51)],
    current_pick: onClockPick,
    last_event_id: 0,
    ...overrides
  };
}

const noop = () => {};
const autopick = vi.fn();
const lifecycle = vi.fn();
const mutations = {
  makePick: { mutate: noop, isPending: false },
  autopick: { mutate: autopick, isPending: false },
  override: { mutate: noop, isPending: false },
  lifecycle: { mutate: lifecycle, isPending: false },
  editPlayerRole: { mutate: noop, isPending: false },
  extendClock: { mutate: noop, isPending: false }
} as unknown as DraftMutations;

const owner: DraftOwner = {
  workspaceId: 2,
  discipline: "overwatch",
  name: "Cup #41",
  href: "/tournaments/5",
  divisionGrid: null,
  isOrganizer: false,
};

const gating = (overrides: Partial<DraftGating>): DraftGating => ({
  myTeamId: null,
  isCaptain: false,
  isAdmin: false,
  isMyPick: false,
  isSpectator: false,
  ...overrides
});

const spectator = gating({ isSpectator: true });
const captainOnClock = gating({ isCaptain: true, isMyPick: true, myTeamId: 10 });
const admin = gating({ isAdmin: true });

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
function room(seat: DraftGating, snapshot: DraftBoard) {
  return (
    <QueryClientProvider client={client}>
      <DraftWorkspace
        owner={owner}
        board={snapshot}
        gating={seat}
        presence={{ users: {}, anonymous_viewer_count: 3 }}
        options={null}
        optionsLoading={false}
        onRetryOptions={noop}
        connectionState="connected"
        viewParams={{ role: "all", sort: "rank", view: "pool", pool: "available", teams: "rosters", query: "" }}
        onViewParamsChange={noop}
        mutations={mutations}
        divisionGrid={{ tiers: [] }}
        ontology={OW_METADATA}
        onlineCaptainIds={new Set()}
      />
    </QueryClientProvider>
  );
}

// The whole page, the card's layer in <body> included. Quotes unescaped so assertions can name the translation
// payloads as written.
function render(seat: DraftGating, snapshot: DraftBoard = board()) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(room(seat, snapshot)));
  const html = document.body.innerHTML.replaceAll("&quot;", '"');
  title = document.title;
  act(() => root.unmount());
  container.remove();
  return html;
}

/** The tab's title while the last rendered room stood. */
let title = "";

const NOBODY = new Map();
beforeEach(() => {
  playedSubRoles.mockReturnValue(NOBODY);
});

describe("DraftWorkspace seats", () => {
  test("a spectator reads the clock, and gets no organizer controls", () => {
    const html = render(spectator);

    expect(html).toContain('role="timer"');
    expect(html).toContain("shell.seat.spectator");
    expect(html).toContain("shell.strip.picking");
    expect(html).not.toContain("admin.dock");
    expect(html).not.toContain("admin.pause");
  });

  test("a captain on the clock is told it is their turn", () => {
    const html = render(captainOnClock);

    expect(html).toContain('shell.seat.captain:{"team":"Team 10"}');
    expect(html).toContain("shell.strip.myTurn");
    expect(html).not.toContain("admin.dock");
  });

  test("the tab's title names the turn only while it is the captain's own", () => {
    document.title = "Draft";
    render(gating({ isCaptain: true, myTeamId: 11 }));
    expect(title).toBe("Draft");

    render(captainOnClock);
    expect(title).toBe("● yourTurn");
    expect(document.title).toBe("Draft");
  });

  test("a captain waiting for their turn sees how far away it is", () => {
    const html = render(gating({ isCaptain: true, myTeamId: 11 }));

    expect(html).toContain('shell.strip.myTurnIn:{"count":1}');
    expect(html).not.toContain("shell.strip.myTurn<");
  });

  test("an admin gets the organizer controls, a captain does not", () => {
    const adminHtml = render(admin);
    const captainHtml = render(gating({ isCaptain: true, myTeamId: 10 }));

    expect(adminHtml).toContain("shell.seat.admin");
    expect(adminHtml).toContain("admin.pause");
    // The journal and the autopick are behind the menu.
    expect(adminHtml).toContain("admin.more");
    expect(adminHtml).toContain('shell.admin.captainsOnline:{"online":0,"total":2}');
    expect(captainHtml).not.toContain("admin.pause");
  });

  test("an admin who also captains keeps both affordances", () => {
    const html = render(gating({ isAdmin: true, isCaptain: true, isMyPick: true, myTeamId: 10 }));

    expect(html).toContain('shell.seat.captain_admin:{"team":"Team 10"}');
    expect(html).toContain("admin.pause");
    expect(html).toContain("shell.strip.myTurn");
  });

  test("rollback names the pick it would undo", () => {
    const done: DraftPick = { ...onClockPick, status: "completed", picked_player_id: 50 };
    const next: DraftPick = { ...onClockPick, id: 2, overall_no: 2, pick_in_round: 2, draft_team_id: 11 };
    const html = render(admin, board({ picks: [done, next], current_pick: next }));

    expect(html).toContain('shell.admin.rollbackPick:{"pick":1}');
  });

  test("the header links back to the tournament and counts the room", () => {
    const html = render(spectator);

    expect(html).toContain('href="/tournaments/5"');
    expect(html).toContain("Cup #41");
    expect(html).toContain('shell.viewers:{"count":3}');
    expect(html).toContain("shell.pickTime:");
  });
});

describe("an organizer's confirmation", () => {
  const taken = (pick: DraftPick, by: number): DraftPick => ({ ...pick, status: "completed", picked_player_id: by });
  const second: DraftPick = { ...onClockPick, id: 2, overall_no: 2, pick_in_round: 2, draft_team_id: 11 };
  const third: DraftPick = { ...second, id: 3, overall_no: 3 };
  const afterOne = board({ picks: [taken(onClockPick, 50), second, { ...third, status: "upcoming" }], current_pick: second });
  const afterTwo = board({ picks: [taken(onClockPick, 50), taken(second, 51), third], current_pick: third });

  /** Mounts the organizer's room; `show` moves the board on under whatever stands open. */
  function mount(snapshot: DraftBoard) {
    autopick.mockReset();
    lifecycle.mockReset();
    document.body.innerHTML = "";
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    const show = (next: DraftBoard) => act(() => root.render(room(admin, next)));
    show(snapshot);
    return { show, unmount: () => act(() => root.unmount()) };
  }
  const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]")!;
  const named = (root: ParentNode, name: string) =>
    [...root.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find((node) => (node.getAttribute("aria-label") ?? node.textContent)?.startsWith(name))!;
  const press = (node: HTMLElement) => act(() => node.click());
  const openMenu = () => act(() => { named(document, "admin.more").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });

  test("the autopick is for the team it was opened on, and takes no later turn", () => {
    const { show, unmount } = mount(board());
    openMenu();
    press(named(document, "shell.admin.autopickNow"));
    expect(dialog().textContent).toContain('admin.autopickTitle:{"team":"Team 10"}');

    show(afterOne);
    expect(dialog().textContent).toContain('picked:{"pick":1,"team":"Team 10","player":"P50"}');
    press(named(dialog(), "island.close"));
    expect(autopick).not.toHaveBeenCalled();
    unmount();
  });

  test("the autopick follows its own pick through an extension", () => {
    const { show, unmount } = mount(board());
    openMenu();
    press(named(document, "shell.admin.autopickNow"));
    const extended = { ...onClockPick, version: 3 };
    show(board({ picks: [extended], current_pick: extended }));
    press(named(dialog(), "shell.admin.autopickNow"));
    expect(autopick).toHaveBeenCalledWith({ pickId: 1, teamId: 10, version: 3 }, expect.anything());
    unmount();
  });

  test("a rollback names its pick to the server, and undoes no newer one", () => {
    const { show, unmount } = mount(afterOne);
    press(named(document, 'shell.admin.rollbackPick:{"pick":1}'));
    press(named(dialog(), "shell.admin.rollbackPick"));
    expect(lifecycle).toHaveBeenCalledWith({ sessionId: 1, action: "rollback", pick: taken(onClockPick, 50) }, expect.anything());

    lifecycle.mockReset();
    press(named(document, 'shell.admin.rollbackPick:{"pick":1}'));
    show(afterTwo);
    expect(dialog().textContent).toContain('picked:{"pick":2,"team":"Team 11","player":"P51"}');
    press(named(dialog(), "island.close"));
    expect(lifecycle).not.toHaveBeenCalled();
    unmount();
  });

  test("a rollback leaves the player another organizer had the captain take instead", () => {
    const { show, unmount } = mount(afterOne);
    press(named(document, 'shell.admin.rollbackPick:{"pick":1}'));
    show(board({ picks: [taken(onClockPick, 51), second], current_pick: second }));
    expect(dialog().textContent).toContain('picked:{"pick":1,"team":"Team 10","player":"P51"}');
    press(named(dialog(), "island.close"));
    expect(lifecycle).not.toHaveBeenCalled();
    unmount();
  });

  test("the autopick is not for another team that got the same pick", () => {
    const { show, unmount } = mount(board());
    openMenu();
    press(named(document, "shell.admin.autopickNow"));
    const reseated = { ...onClockPick, draft_team_id: 11 };
    show(board({ picks: [reseated], current_pick: reseated }));
    press(named(dialog(), "island.close"));
    expect(autopick).not.toHaveBeenCalled();
    unmount();
  });

  test("a pause keeps the autopick back and says why", () => {
    const { unmount } = mount(board({}, { status: "paused" }));
    openMenu();
    const item = named(document, "shell.admin.autopickNow");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("shell.banner.pausedAdmin");
    unmount();
  });
});

describe("DraftWorkspace banner", () => {
  test("a pause reads differently to the captain waiting on it than to a spectator", () => {
    const paused = board({}, { status: "paused" });

    expect(render(gating({ isCaptain: true, myTeamId: 10 }), paused)).toContain("shell.banner.pausedCaptain");
    expect(render(spectator, paused)).toContain("shell.banner.pausedSpectator");
  });

  test("a blocked draft links the organizer to the fix, nobody else", () => {
    const blocked = board({}, { status: "paused", blocked_reason: "role_shortage" });
    const link = 'href="/admin/tournaments/5/teams/draft"';

    expect(render(admin, blocked)).toContain("shell.banner.blocked.role_shortage");
    expect(render(admin, blocked)).toContain(link);
    expect(render(spectator, blocked)).not.toContain(link);
  });

  test("a mix lobby's blocked draft has no tournament page to link the organizer to", () => {
    const blocked = board({}, { status: "paused", blocked_reason: "role_shortage", tournament_id: null, custom_game_id: 3, lobby_index: 0 });
    const html = render(admin, blocked);

    expect(html).toContain("shell.banner.blocked.role_shortage");
    expect(html).not.toContain("/admin/tournaments/");
  });

  test("overtime is told beside the team it belongs to, not on a line that would move the board", () => {
    const pick = { ...onClockPick, overtime_started_at: "2026-06-05T00:00:45Z" };
    const html = render(spectator, board({ current_pick: pick, picks: [pick] }));

    expect(html).toContain("stage.fact.over");
    expect(html).toContain("Team 10");
    expect(html).not.toContain("shell.banner.");
  });

  const finished = (session: Partial<DraftBoard["session"]> = {}) =>
    board(
      {
        current_pick: null,
        picks: [{ ...onClockPick, status: "completed", picked_player_id: 50, target_role: { dimension: "player_role", role: "support" } }],
        players: [player(50, { status: "picked", drafted_by_team_id: 10 }), player(51)]
      },
      { status: "completed", ...session }
    );

  test("a finished draft shows its results once, and stops naming a team on the clock", () => {
    const html = render(spectator, finished());

    expect(html).toContain("shell.status.completed");
    expect(html).toContain('finished.fact.teams:{"count":2,"size":5}');
    expect(html).not.toContain("finished.fact.autopicks:");
    expect(html.match(/data-player-name="50"/g)).toHaveLength(1);
    expect(html).not.toContain('role="timer"');
    expect(html).not.toContain("shell.strip.picking");
  });

  test("a card open while the draft finishes keeps the keyboard", () => {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const show = (snapshot: DraftBoard) => act(() => root.render(room(spectator, snapshot)));
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), addEventListener: noop, removeEventListener: noop }));
    show(board());
    act(() => document.querySelector<HTMLElement>('[data-player-name="50"]')?.click());
    expect(document.activeElement?.getAttribute("role")).toBe("dialog");
    show(finished());
    expect(document.activeElement?.getAttribute("role")).toBe("dialog");
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  test("a finished draft keeps the rollback behind the menu, and offers none where the server refuses it", () => {
    const html = render(admin, finished());
    expect(html).toContain("shell.admin.journal");
    expect(html).toContain("admin.more");
    expect(html).not.toContain("shell.admin.rollbackPick");

    expect(render(admin, finished({ custom_game_id: 7 }))).not.toContain("admin.more");
  });
});

describe("DraftWorkspace played sub-roles", () => {
  const known = player(50, { user_id: 7 });
  const container = document.createElement("div");
  let root: Root;
  const show = (seat: DraftGating, snapshot: DraftBoard) => act(() => root.render(room(seat, snapshot)));
  const nameOf = (id: number) => document.querySelector<HTMLElement>(`[data-player-name="${id}"]`);

  beforeEach(() => {
    playedSubRoles.mockReturnValue(new Map([[7, { support: "main_heal" }]]));
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  test("the pool row and the player card name the sub-role the player plays", () => {
    show(spectator, board({ players: [known, player(51)] }));

    expect(playedSubRoles).toHaveBeenLastCalledWith([7], "overwatch");
    expect(nameOf(50)?.closest('[role="listitem"]')?.textContent).toContain("Main Heal");
    expect(nameOf(51)?.closest('[role="listitem"]')?.textContent).not.toContain("Main Heal");
    act(() => nameOf(50)?.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Main Heal");
  });

  test("a selection another team took is told once, not again on every later pick", () => {
    const info = vi.spyOn(notify, "info").mockImplementation(() => "");
    show(captainOnClock, board({ players: [known, player(51)] }));
    act(() => nameOf(50)?.closest<HTMLElement>('[role="listitem"]')?.click());
    const taken = { ...known, status: "picked" as const, drafted_by_team_id: 11 };
    show(captainOnClock, board({ players: [taken, player(51)] }));
    show(captainOnClock, board({ players: [taken, player(51, { status: "picked", drafted_by_team_id: 10 })] }));

    expect(info).toHaveBeenCalledTimes(1);
  });
});
