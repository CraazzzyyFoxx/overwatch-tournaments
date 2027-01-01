// @vitest-environment happy-dom
//
// The player's own strip under the mix header. What is load-bearing:
//
//  1. it says the one most specific thing that is true of them: away, else their
//     lobby, team and captain, else their place in the queue; and it is not
//     there at all when they have no seat and nothing keeps them from one --
//     joining is the header's button;
//  2. a blocker that only an account link can fix offers the link, because the
//     player cannot discover "go link Battle.net" from a refusal alone;
//  3. the roles sit behind one button: `can_edit_roles=false` prints them and
//     renders no editor -- a disabled editor is a lie -- else each edit writes at
//     once, the order and the flex flag and nothing else, and a settled write
//     puts the server's seat back;
//  4. leaving is always offered to somebody on the roster, even while every
//     other action is blocked -- an unlinked account must still be able to go.
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { MixSelfSeat, MixSelfState } from "@/services/custom-game.service";

import { PickupMySeatPanel } from "./PickupMySeatPanel";
import { DEADLOCK_OWNER, OW_OWNER } from "./mix-owner.fixture";
import type { MixOwner, MySeatTeam } from "./pickup-lineup";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// A decorative icon sits beside the role's name; a bare one stands in for it, so it names the role code here.
vi.mock("@/components/PlayerRoleIcon", () => ({
  default: ({ role, decorative }: { role: string; decorative?: boolean }) =>
    decorative ? null : <span role="img" aria-label={role} />,
}));
// Drag itself is not what this pins, and dnd-kit resolves its own React copy
// under bun/node, so the sortable wrapper and its hook render inertly here.
vi.mock("@/components/kit/SortableRows", () => ({
  SortableRows: ({
    items,
    children,
  }: {
    items: readonly unknown[];
    children: (item: unknown, index: number) => unknown;
  }) => <div>{items.map((item, index) => children(item, index))}</div>,
  useSortableRow: () => ({ ref: () => {}, style: {}, handleProps: {}, isDragging: false }),
  SortableGrip: () => null,
}));

const openSettings = vi.fn();
vi.mock("@/stores/account-settings-modal.store", () => ({
  useAccountSettingsModalStore: (selector: (state: { open: (tab?: string) => void }) => unknown) =>
    selector({ open: openSettings }),
}));

const onLeave = vi.fn();
const onSave = vi.fn();
const onSetAway = vi.fn();

function seat(overrides: Partial<MixSelfSeat> = {}): MixSelfSeat {
  return {
    participation: "pool",
    roles: ["tank", "damage"].map((role) => ({ dimension: "player_role", role })),
    is_flex: false,
    ranks: { tank: 3300, damage: 2700, support: null },
    current_lobby: null,
    workspace_member_id: 7,
    away: false,
    voice_url: null,
    last_rank_change: null,
    ...overrides,
  };
}

function state(overrides: Partial<MixSelfState> = {}): MixSelfState {
  return {
    custom_game_id: 12,
    name: "Thursday scrim",
    status: "balanced",
    self_signup: "pool",
    self_role_edit: true,
    lobby_count: 1,
    seat: seat(),
    unranked_roles: [],
    policy: {
      can_join: false,
      can_leave: true,
      can_edit_roles: true,
      can_set_away: true,
      join_blocker: "already_joined",
      edit_blocker: null,
      away_blocker: null,
    },
    ...overrides,
  };
}

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

const roots: { unmount: () => void }[] = [];
let rerender: (saving: boolean) => Promise<void> = async () => {};

type SeatProps = { myTeam: MySeatTeam | null; queuePosition: number | null; roomHref: string | null };

async function mount(value: MixSelfState, owner: MixOwner = OW_OWNER, props: Partial<SeatProps> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (saving: boolean) =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <PickupMySeatPanel
          state={value}
          owner={owner}
          saving={saving}
          onLeave={onLeave}
          onSave={onSave}
          myTeam={props.myTeam ?? null}
          queuePosition={props.queuePosition ?? null}
          onSetAway={onSetAway}
          roomHref={props.roomHref ?? null}
        />
      </NextIntlClientProvider>,
    );
  rerender = async (saving) => {
    await act(async () => {
      render(saving);
      await tick();
    });
  };
  await act(async () => {
    render(false);
  });
  await act(async () => {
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

function byName(scope: ParentNode, name: string) {
  return (
    [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === name) ?? null
  );
}

/** Opens the roles and returns the document: the popover is portalled out of the strip. */
async function openRoles(scope: ParentNode) {
  await click(byName(scope, "Your roles"));
  return document.body;
}

const roleRefs = (...roles: string[]) => roles.map((role) => ({ dimension: "player_role", role }));

describe("what the last match did to their rank", () => {
  it.each([
    ["a gain", 3250, "3200 → 3250", "text-success"],
    ["a loss", 3150, "3200 → 3150", "text-danger"],
  ])("shows %s as that match left it, whatever the rank is now", async (_, after, shown, tone) => {
    const change = { role: "tank", before: 3200, after };
    const scope = await mount(state({ seat: seat({ ranks: { tank: 4000 }, last_rank_change: change }) }));

    const line = [...scope.querySelectorAll("p")].find((node) => node.textContent?.includes("→"));
    expect(line?.querySelector("[aria-hidden]")?.textContent).toBe(shown);
    expect(line?.querySelector("b")?.className).toContain(tone);
    expect(line?.querySelector(".sr-only")?.textContent).toBe(
      `Last match, Tank: your rank went from 3200 to ${after}`,
    );
  });

  it("names no role in a game with one rank", async () => {
    const scope = await mount(
      state({ seat: seat({ last_rank_change: { role: "tank", before: 3250, after: 3300 } }) }),
      DEADLOCK_OWNER,
    );
    expect(scope.textContent).toContain("Last match: your rank went from 3250 to 3300");
  });

  it("is silent when that match moved nothing", async () => {
    const scope = await mount(state());
    expect(scope.textContent).not.toContain("→");
    expect(scope.textContent).not.toContain("Last match");
  });
});

/** Somebody with no seat, and what the policy says about getting one. */
function outside(join_blocker: MixSelfState["policy"]["join_blocker"]): MixSelfState {
  return state({
    seat: null,
    policy: {
      can_join: join_blocker == null,
      can_leave: false,
      can_edit_roles: false,
      can_set_away: false,
      join_blocker,
      edit_blocker: "not_on_roster",
      away_blocker: null,
    },
  });
}

function team(captainUuid: string | null): MySeatTeam {
  const member = (uuid: string, name: string, role: string) => ({
    uuid,
    display: { name, tag: null, canonical: null, snapshot: null },
    role,
    isCaptain: uuid === captainUuid,
    isMe: uuid === "7",
  });
  return {
    lobbyIndex: 1,
    teamName: "Owls",
    nextMapId: null,
    lobbyCode: null,
    members: [member("9", "Egor", "tank"), member("7", "karin", "damage")],
  };
}

beforeEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    act(() => root?.unmount());
  }
  document.body.innerHTML = "";
  openSettings.mockReset();
  onLeave.mockReset();
  onSave.mockReset();
  onSetAway.mockReset();
});

describe("PickupMySeatPanel blockers", () => {
  it("offers account settings when only a link is missing", async () => {
    const blocked = outside("battlenet_not_linked");
    const scope = await mount({ ...blocked, policy: { ...blocked.policy, edit_blocker: "battlenet_not_linked" } });

    expect(scope.textContent).toContain("Link your Battle.net account to join.");
    await click(byName(scope, "Open account settings"));

    expect(openSettings).toHaveBeenCalledWith("profile");
  });

  it("offers no account settings for a blocker linking cannot fix", async () => {
    const scope = await mount(outside("signup_closed"));

    expect(scope.textContent).toContain("The host has not opened signup.");
    expect(byName(scope, "Open account settings")).toBeNull();
  });

  it("is not there for somebody who can simply join: that is the header's button", async () => {
    const scope = await mount(outside(null));

    expect(scope.textContent).toBe("");
  });

  it("still lets an unlinked player on the roster leave", async () => {
    const scope = await mount(
      state({
        policy: {
          can_join: false,
          can_leave: true,
          can_edit_roles: false,
          join_blocker: "battlenet_not_linked",
          edit_blocker: "battlenet_not_linked",
          can_set_away: false,
          away_blocker: null,
        },
      }),
    );

    await click(byName(scope, "Leave"));

    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});

describe("PickupMySeatPanel status", () => {
  it("names a seated player's lobby, team and captain", async () => {
    const seated = state({ lobby_count: 2, seat: seat({ current_lobby: 1 }) });

    expect((await mount(seated, OW_OWNER, { myTeam: team("9") })).textContent).toContain(
      "Lobby B · Owls, captain Egor",
    );
    expect((await mount(seated, OW_OWNER, { myTeam: team("7") })).textContent).toContain(
      "Lobby B · Owls, you are the captain",
    );
  });

  it("leaves the lobby out while the mix runs only one", async () => {
    const scope = await mount(state({ seat: seat({ current_lobby: 0 }) }), OW_OWNER, {
      myTeam: { ...team("9"), lobbyIndex: 0 },
    });

    expect(scope.textContent).toContain("Owls, captain Egor");
    expect(scope.textContent).not.toContain("Lobby A");
  });

  it("names the lobby of a player whose draft has not put them in a team yet", async () => {
    const scope = await mount(state({ lobby_count: 6, seat: seat({ current_lobby: 4 }) }));

    expect(scope.textContent).toContain("You are in lobby E");
  });

  it("tells a waiting player their place in line, and a benched one that the host decides", async () => {
    const waiting = await mount(state(), OW_OWNER, { queuePosition: 3 });
    expect(waiting.textContent).toContain("You are in play, waiting for a seat, number 3 in line");

    const benched = await mount(state({ seat: seat({ participation: "benched" }) }), OW_OWNER, { queuePosition: 3 });
    expect(benched.textContent).toContain("You signed up, the host puts you in play");
    expect(benched.textContent).not.toContain("in line");
  });

  it("warns about a role no rank answers for", async () => {
    const scope = await mount(state({ unranked_roles: ["support"] }));

    expect(scope.textContent).toContain("No rank yet: Support.");
  });
});

describe("PickupMySeatPanel actions", () => {
  it("lets a player step away, and brings them back with one press", async () => {
    await click(byName(await mount(state()), "Step away"));
    expect(onSetAway).toHaveBeenLastCalledWith(true);

    // Away beats the team that seats them.
    const away = await mount(state({ seat: seat({ away: true, current_lobby: 1 }) }), OW_OWNER, { myTeam: team("9") });
    expect(away.textContent).toContain("You are away, no team takes you");
    expect(away.textContent).not.toContain("Owls");
    expect(byName(away, "Step away")).toBeNull();
    await click(byName(away, "I'm back"));
    expect(onSetAway).toHaveBeenLastCalledWith(false);
  });

  it("offers no away switch when the policy refuses it", async () => {
    const scope = await mount(
      state({ policy: { ...state().policy, can_set_away: false, away_blocker: "battlenet_not_linked" } }),
    );

    expect(byName(scope, "Step away")).toBeNull();
  });

  it("links the team's voice to whoever plays, not to whoever stepped away", async () => {
    const voice_url = "https://discord.com/channels/1/2";
    const link = (scope: ParentNode) => scope.querySelector(`a[href="${voice_url}"]`);

    const playing = seat({ current_lobby: 1, voice_url });
    expect(link(await mount(state({ seat: playing }), OW_OWNER, { myTeam: team("9") }))).not.toBeNull();
    expect(
      link(await mount(state({ seat: { ...playing, away: true } }), OW_OWNER, { myTeam: team("9") })),
    ).toBeNull();
  });

  it("links their lobby's room while something plays out there", async () => {
    const seated = state({ seat: seat({ current_lobby: 1 }) });
    const roomHref = "/balancer/mix/12/lobby/B";

    const open = await mount(seated, OW_OWNER, { roomHref });
    expect(open.querySelector(`a[href="${roomHref}"]`)?.textContent).toBe("Open room");
    expect((await mount(seated)).querySelector("a")).toBeNull();
  });
});

describe("PickupMySeatPanel roles", () => {
  it("prints the roles, and edits nothing, while the host keeps role editing to themselves", async () => {
    const scope = await mount(
      state({
        self_role_edit: false,
        seat: seat({ roles: roleRefs("damage", "tank"), is_flex: true }),
        policy: { ...state().policy, can_edit_roles: false, edit_blocker: "role_edit_off" },
      }),
    );
    expect(scope.textContent).toContain("The host edits roles in this mix.");

    const page = await openRoles(scope);
    // The on roles in priority order, each with its rank, then Full flex. Support is off, so it is not there at all.
    expect([...page.querySelectorAll('[role="img"]')].map((node) => node.getAttribute("aria-label"))).toEqual([
      "damage",
      "tank",
    ]);
    expect(page.textContent).toMatch(/2700.*3300.*Full flex/);
    // Not even a disabled control.
    expect(page.querySelectorAll('[role="switch"]')).toHaveLength(0);
  });

  it("writes each edit as it is made: the role order and the flex flag", async () => {
    const page = await openRoles(await mount(state()));

    await click(page.querySelector('[aria-label="Support for you"]'));
    expect(onSave).toHaveBeenLastCalledWith({ roles: roleRefs("tank", "damage", "support"), is_flex: false });

    await click(page.querySelector('[aria-label="Full flex for you"]'));
    expect(onSave).toHaveBeenLastCalledWith({ roles: roleRefs("tank", "damage", "support"), is_flex: true });
  });

  it("puts the server's seat back once a write settles without it", async () => {
    const page = await openRoles(await mount(state()));
    const support = () => page.querySelector('[aria-label="Support for you"]');

    await click(support());
    await rerender(true);
    expect(support()?.getAttribute("aria-checked")).toBe("true");

    // The write was refused: the seat the server still holds has no Support.
    await rerender(false);
    expect(support()?.getAttribute("aria-checked")).toBe("false");
  });

  it("shows a rank and never edits it", async () => {
    const page = await openRoles(await mount(state()));

    expect(page.textContent).toContain("3300");
    expect(page.querySelectorAll('input[inputmode="numeric"]')).toHaveLength(0);
  });

  it("offers no Full flex in a game without it and never sends one", async () => {
    const page = await openRoles(await mount(state({ seat: seat({ is_flex: true }) }), { ...OW_OWNER, flex: false }));

    expect(page.querySelector('[aria-label="Full flex for you"]')).toBeNull();
    await click(page.querySelector('[aria-label="Support for you"]'));
    expect(onSave).toHaveBeenLastCalledWith({ roles: roleRefs("tank", "damage", "support"), is_flex: false });
  });

  it("has no roles to open in a one-role game, and names none when the rank is missing", async () => {
    const scope = await mount(
      state({ seat: seat({ roles: null, ranks: { agent: null } }), unranked_roles: ["agent"] }),
      DEADLOCK_OWNER,
    );

    expect(byName(scope, "Your roles")).toBeNull();
    expect(scope.textContent).toContain("No rank yet. The host will fill it in.");
    expect(scope.textContent).not.toContain("Agent");
  });
});
