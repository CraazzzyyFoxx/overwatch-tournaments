// @vitest-environment happy-dom
//
// The people card: whoever no lobby seats, each a tick away from the next match. Pinned here:
//
//  1. nobody stands on the page twice, and a tick never moves a row;
//  2. the button that forms teams, and the words that say why it waits;
//  3. an unrecorded lineup is never replaced without asking;
//  4. role supply is counted the way the solver counts -- a selected role with no rank is not supply;
//  5. emptying the mix and applying the rotation hints ask first, the hints naming everybody they move;
//  6. a viewer reads the card but gets nothing to press.
//
// What one row does with a click is `_components/LineupRow.behavior.test.tsx`.
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { CustomGamePlayer, RotationRecommendation } from "@/services/custom-game.service";

import { PickupLobbyPanel, type MixForming } from "./PickupLobbyPanel";
import { DEADLOCK_OWNER, LOL_OWNER, OW_OWNER } from "./mix-owner.fixture";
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

const onPatchPlayer = vi.fn();
const onOpenPlayer = vi.fn();
const onTickAll = vi.fn();
const onOpenPool = vi.fn();
const onApplyRotationHints = vi.fn();
const onClear = vi.fn();
const onForm = vi.fn();
const onBalance = vi.fn();
const onOpenSignup = vi.fn();

const handleDisplay = (handle: string) => ({ name: handle, tag: null, canonical: handle, snapshot: null });

function row(overrides: Partial<CustomGamePlayer> = {}): CustomGamePlayer {
  return {
    id: 1,
    workspace_member_id: 7,
    player_id: null,
    display_name: null,
    display: handleDisplay(overrides.identity?.handle ?? "Aria#1111"),
    identity: { provider: "battlenet", handle: "Aria#1111" },
    sort_order: 0,
    participation: "pool",
    role_selection_mode: "all_ranked",
    is_flex: false,
    away: false,
    roles: null,
    ranks: { tank: 2400, damage: 2600, support: 2500 },
    rank_sources: { tank: "workspace", damage: "workspace", support: "workspace" },
    author_ranks: {},
    ...overrides,
  };
}

/** Member `n` of the mix, named `Pn#1111`, in order of arrival. */
const member = (n: number, overrides: Partial<CustomGamePlayer> = {}) =>
  row({
    id: n,
    workspace_member_id: n,
    sort_order: n,
    identity: { provider: "battlenet", handle: `P${n}#1111` },
    ...overrides,
  });
const members = (count: number) => Array.from({ length: count }, (_, index) => member(index + 1));

const roleRefs = (...roles: string[]) => roles.map((role) => ({ dimension: "player_role", role }));

function hint(overrides: Partial<RotationRecommendation> = {}): RotationRecommendation {
  return {
    workspace_member_id: 7,
    status: "neutral",
    reason: "default",
    consecutive_sat: 0,
    consecutive_played: 0,
    games_played: 0,
    ...overrides,
  };
}

function settle() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

let root: Root | null = null;

/** Replaces the card mounted before it, so an open menu or dialog never outlives its own. */
async function mount(
  rows: CustomGamePlayer[],
  props: {
    canWrite?: boolean;
    over?: boolean;
    seated?: number[];
    lobbyCount?: number;
    owner?: MixOwner;
    rotation?: RotationRecommendation[];
    forming?: Partial<MixForming>;
    openSignup?: { label: string; pending: boolean; onOpen: () => void };
    locale?: "en" | "ru";
  } = {},
) {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
  const container = document.createElement("div");
  document.body.appendChild(container);
  const next = createRoot(container);
  root = next;
  await act(async () => {
    next.render(
      <NextIntlClientProvider locale={props.locale ?? "en"} messages={props.locale === "ru" ? ru : en}>
        <PickupLobbyPanel
          canWrite={props.canWrite ?? true}
          over={props.over ?? false}
          rows={rows}
          seated={new Set(props.seated)}
          lobbyCount={props.lobbyCount ?? 1}
          owner={props.owner ?? OW_OWNER}
          myMemberId={null}
          rotation={props.rotation ?? []}
          forming={{
            kind: "balance",
            pending: false,
            onForm,
            formed: false,
            atRisk: false,
            liveLetters: [],
            drafting: false,
            ...props.forming,
          }}
          onPatchPlayer={onPatchPlayer}
          onOpenPlayer={onOpenPlayer}
          onTickAll={onTickAll}
          tickingAll={false}
          onOpenPool={onOpenPool}
          onApplyRotationHints={onApplyRotationHints}
          applyingHints={false}
          onClear={onClear}
          clearing={false}
          openSignup={props.openSignup}
        />
      </NextIntlClientProvider>,
    );
  });
  await act(settle);
  return container;
}

function click(node: Element | null | undefined) {
  if (!node) throw new Error("Expected a clickable node");
  return act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();
  });
}

function byLabel(scope: ParentNode, label: string) {
  return scope.querySelector(`[aria-label="${label}"]`);
}

function button(scope: ParentNode, name: string) {
  return [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === name) ?? null;
}

/** Some element reads exactly this, so "Match is on" is not found inside "Match is on in lobby A". */
function reads(scope: ParentNode, text: string) {
  return [...scope.querySelectorAll("*")].some((node) => node.textContent?.trim() === text);
}

const title = (scope: ParentNode) => scope.querySelector("h2")?.textContent;
const names = (scope: ParentNode) =>
  [...scope.querySelectorAll("li")].map((item) => item.textContent?.match(/P\d+/)?.[0]);
const dialog = () => document.querySelector('[role="alertdialog"]');

async function openMenu(scope: ParentNode) {
  await click(byLabel(scope, "More player actions"));
  return (name: string) =>
    [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent?.trim() === name) ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PickupLobbyPanel list", () => {
  it("lists everybody before there are teams, and only who no lobby seats after", async () => {
    const before = await mount(members(3));
    expect(title(before)).toBe("Players");
    expect(names(before)).toEqual(["P1", "P2", "P3"]);

    const after = await mount(members(3), { seated: [1, 3], forming: { formed: true } });
    expect(title(after)).toBe("Not playing now");
    expect(names(after)).toEqual(["P2"]);
  });

  it("keeps the order of arrival whoever is unticked", async () => {
    const scope = await mount([member(3), member(1, { participation: "benched" }), member(2, { away: true })]);

    expect(names(scope)).toEqual(["P1", "P2", "P3"]);
  });

  it("writes a tick to the member it was pressed on", async () => {
    const scope = await mount(members(2));

    await click(byLabel(scope, "P2#1111: playing"));

    expect(onPatchPlayer.mock.calls).toEqual([[2, { participation: "benched" }]]);
  });

  it("says so once the lobbies seat everybody", async () => {
    const scope = await mount(members(2), { seated: [1, 2], forming: { formed: true } });

    expect(scope.textContent).toContain("Everyone is playing.");
    expect(names(scope)).toEqual([]);
  });

  it("names whoever the last teams of a closed mix left out, with nothing left to count", async () => {
    const scope = await mount(members(3), { canWrite: false, over: true, seated: [1], forming: { formed: true } });

    expect(title(scope)).toBe("Everyone else");
    expect(names(scope)).toEqual(["P2", "P3"]);
    expect(scope.textContent).not.toContain("of 10 playing");
  });
});

describe("PickupLobbyPanel forming teams", () => {
  it.each([
    ["balance", false, "Build teams"],
    ["balance", true, "Rebuild"],
    ["draft", false, "Draft"],
    ["draft", true, "New draft"],
    ["shuffle", false, "Shuffle into lobbies"],
    ["split", false, "Split into lobbies"],
  ] as const)("forms by %s (formed: %s) under the name %s, without asking", async (kind, formed, name) => {
    const scope = await mount(members(10), { forming: { kind, formed } });

    await click(button(scope, name));

    expect(dialog()).toBeNull();
    expect(onForm).toHaveBeenCalledTimes(1);
  });

  it("waits for enough ticks, counting neither the bench nor the away", async () => {
    const scope = await mount([
      ...members(8),
      member(9, { participation: "benched" }),
      member(10, { away: true }),
    ]);

    expect(reads(scope, "8 of 10 playing")).toBe(true);
    expect(button(scope, "Build teams")?.disabled).toBe(true);
  });

  it("asks for the seats of every lobby", async () => {
    const scope = await mount(members(10), { lobbyCount: 2, forming: { kind: "shuffle" } });

    expect(reads(scope, "10 of 20 playing")).toBe(true);
    expect(button(scope, "Shuffle into lobbies")?.disabled).toBe(true);
  });

  it("says when the seats are taken and when there are more players than seats", async () => {
    expect(reads(await mount(members(10)), "10 playing, every seat taken")).toBe(true);
    expect(reads(await mount(members(11)), "11 playing, 10 seats")).toBe(true);
  });

  it("counts again after the teams are formed only when the next ones cannot be", async () => {
    const seated = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const enough = await mount(members(12), { seated, forming: { formed: true } });
    expect(enough.textContent).not.toMatch(/\d playing/);
    expect(button(enough, "Rebuild")?.disabled).toBe(false);

    const tooFew = await mount(members(9), { seated: seated.slice(0, 8), forming: { formed: true } });
    expect(reads(tooFew, "9 of 10 playing")).toBe(true);
    expect(button(tooFew, "Rebuild")?.disabled).toBe(true);
  });

  it("waits for a match to end, naming the lobbies when there are several", async () => {
    const one = await mount(members(10), { forming: { formed: true, liveLetters: ["A"] } });
    expect(reads(one, "Match is on")).toBe(true);
    expect(button(one, "Rebuild")?.disabled).toBe(true);

    const several = await mount(members(30), {
      lobbyCount: 3,
      forming: { kind: "shuffle", formed: true, liveLetters: ["A", "C"] },
    });
    expect(reads(several, "Match is on in lobby A, C")).toBe(true);
    expect(button(several, "Shuffle into lobbies")?.disabled).toBe(true);
  });

  it("waits for the only lobby's draft to end", async () => {
    const scope = await mount(members(10), { forming: { kind: "draft", formed: true, drafting: true } });

    expect(reads(scope, "Draft")).toBe(true);
    expect(button(scope, "New draft")?.disabled).toBe(true);
  });

  it.each([
    ["balance", "Rebuild", "Rebuild this lobby?", "Rebuild anyway"],
    ["draft", "New draft", "Draft this lobby again?", "Draft anyway"],
    ["shuffle", "Shuffle into lobbies", "Shuffle all lobbies?", "Shuffle anyway"],
    ["split", "Split into lobbies", "Split the players again?", "Split anyway"],
  ] as const)("asks before %s replaces a lineup nobody recorded", async (kind, name, question, confirm) => {
    const scope = await mount(members(10), { forming: { kind, formed: true, atRisk: true } });

    await click(button(scope, name));
    expect(dialog()?.textContent).toContain(question);
    expect(onForm).not.toHaveBeenCalled();

    await click(button(document, confirm));
    expect(onForm).toHaveBeenCalledTimes(1);
  });

  it("keeps the unrecorded lineup when the host backs out", async () => {
    const scope = await mount(members(10), { forming: { formed: true, atRisk: true } });

    await click(button(scope, "Rebuild"));
    await click(button(document, "Cancel"));

    expect(dialog()).toBeNull();
    expect(onForm).not.toHaveBeenCalled();
  });

  it("keeps the balancer one menu away from a draft, asking the balancer's own question", async () => {
    const scope = await mount(members(10), { forming: { kind: "draft", formed: true, atRisk: true, onBalance } });

    await click((await openMenu(scope))("Build with balancer"));
    expect(dialog()?.textContent).toContain("Rebuild this lobby?");

    await click(button(document, "Rebuild anyway"));
    expect(onBalance).toHaveBeenCalledTimes(1);
    expect(onForm).not.toHaveBeenCalled();
  });
});

describe("PickupLobbyPanel balancer in the menu", () => {
  it("waits for a running draft, which it would drop", async () => {
    const scope = await mount(members(10), {
      forming: { kind: "draft", formed: true, drafting: true, onBalance },
    });

    const item = (await openMenu(scope))("Build with balancer");
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    await click(item);

    expect(dialog()).toBeNull();
    expect(onBalance).not.toHaveBeenCalled();
  });
});

describe("PickupLobbyPanel tick everyone", () => {
  it("is offered while somebody present is on the bench", async () => {
    const scope = await mount([member(1), member(2, { participation: "benched" })]);

    await click(button(scope, "Tick everyone"));

    expect(onTickAll).toHaveBeenCalledTimes(1);
  });

  it("is not offered when it would change nobody, or once teams are formed", async () => {
    const benched = member(2, { participation: "benched" });

    expect(button(await mount(members(2)), "Tick everyone")).toBeNull();
    expect(button(await mount([member(1), { ...benched, away: true }]), "Tick everyone")).toBeNull();
    expect(
      button(await mount([member(1), benched], { seated: [1], forming: { formed: true } }), "Tick everyone"),
    ).toBeNull();
  });
});

describe("PickupLobbyPanel role supply", () => {
  it("counts the way the solver does, not the way the glyphs look", async () => {
    // Tank is selected but unranked, so it is not supply: 5v5 wants 2 tanks and this lineup can seat none.
    const scope = await mount([
      member(1, { roles: roleRefs("tank", "damage"), ranks: { damage: 2600 } }),
      member(2, { roles: roleRefs("damage"), ranks: { damage: 2500 } }),
    ]);

    expect(reads(scope, "Tank: 2 short")).toBe(true);
    expect(reads(scope, "Damage: 2 short")).toBe(true);
  });

  it("reads League's five positions and their two-seat demand from the mix's own roster shape", async () => {
    const scope = await mount(
      [member(1, { roles: [{ dimension: "position", role: "jungle" }], ranks: { jungle: 2200 } })],
      { owner: LOL_OWNER },
    );

    expect(reads(scope, "Jungle: 1 short")).toBe(true);
    expect(reads(scope, "Top: 2 short")).toBe(true);
    expect(scope.textContent?.match(/: \d short/g)).toHaveLength(5);
  });

  it("has none in a one-role game", async () => {
    const scope = await mount([member(1, { ranks: { agent: 2900 }, rank_sources: { agent: "native" } })], {
      owner: DEADLOCK_OWNER,
    });

    expect(scope.textContent).not.toMatch(/\d short/);
    expect(scope.querySelector('[aria-label^="Roles for"]')).toBeNull();
    expect(scope.textContent).toContain("2900");
  });

  it("asks for twice the roles once two lobbies have to be filled", async () => {
    const tanks = [1, 2, 3].map((n) => member(n, { roles: roleRefs("tank"), ranks: { tank: 2400 } }));

    // One lobby needs 2 tanks, two lobbies need 4 -- three volunteers are short one.
    expect((await mount(tanks)).textContent).not.toContain("Tank:");
    expect(reads(await mount(tanks, { lobbyCount: 2 }), "Tank: 1 short")).toBe(true);
  });

  it("warns once every selected role of a playing member is unranked", async () => {
    const unranked = { roles: roleRefs("tank"), ranks: { damage: 2600 } };

    expect((await mount([member(1, unranked)])).textContent).toContain("1 player has no ranked role");
    expect((await mount([member(1, { ...unranked, participation: "benched" })])).textContent).not.toContain(
      "no ranked role",
    );
  });

  it("forms no teams with somebody the server would refuse them all for", async () => {
    const unranked = { roles: roleRefs("tank"), ranks: { damage: 2600 } };

    expect(button(await mount([...members(10), member(11, unranked)]), "Build teams")?.disabled).toBe(true);
    const rested = await mount([...members(10), member(11, { ...unranked, participation: "benched" })]);
    expect(button(rested, "Build teams")?.disabled).toBe(false);
  });
});

describe("PickupLobbyPanel empty mix", () => {
  it("gives the host both ways to fill it", async () => {
    const scope = await mount([], { openSignup: { label: "Open signup", pending: false, onOpen: onOpenSignup } });
    expect(scope.textContent).toContain("Nobody yet.");
    expect(button(scope, "Build teams")).toBeNull();

    await click(button(scope, "Add players"));
    expect(onOpenPool).toHaveBeenCalledTimes(1);

    await click(button(scope, "Open signup"));
    expect(onOpenSignup).toHaveBeenCalledTimes(1);
  });

  it("tells a viewer nobody is here, with nothing to press", async () => {
    const scope = await mount([], { canWrite: false });

    expect(scope.textContent).toContain("No players have been added to this mix.");
    expect(scope.querySelector("button")).toBeNull();
  });
});

describe("PickupLobbyPanel menu", () => {
  it("confirms before emptying the mix", async () => {
    const scope = await mount(members(2));

    await click((await openMenu(scope))("Remove everyone"));
    expect(dialog()?.textContent).toContain("removes all 2 players");
    expect(onClear).not.toHaveBeenCalled();

    await click(button(document, "Remove everyone"));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("names everybody the rotation hints move, seated players included, before applying them", async () => {
    const scope = await mount([member(1), member(2), member(3, { participation: "benched" }), member(4)], {
      seated: [1, 2],
      forming: { formed: true },
      rotation: [
        hint({ workspace_member_id: 1, status: "should_rest", reason: "played_streak", consecutive_played: 3 }),
        hint({ workspace_member_id: 2 }),
        hint({ workspace_member_id: 3, status: "must_play", reason: "owed_seat", consecutive_sat: 1 }),
        hint({ workspace_member_id: 4, status: "must_play", reason: "owed_seat", consecutive_sat: 1 }),
      ],
    });

    await click((await openMenu(scope))("Apply 3 rotation hints"));
    expect(dialog()?.textContent).toContain("Apply the rotation hints?");
    expect(dialog()?.textContent).toContain("Guaranteed a seat: P3#1111, P4#1111");
    expect(dialog()?.textContent).toContain("Resting on the bench: P1#1111");
    expect(dialog()?.textContent).not.toContain("P2#1111");
    expect(onApplyRotationHints).not.toHaveBeenCalled();

    await click(button(document, "Apply"));
    expect(onApplyRotationHints).toHaveBeenCalledTimes(1);
  });

  it("leaves the lineup alone when the host backs out of the hints", async () => {
    const scope = await mount([row()], {
      rotation: [hint({ status: "should_rest", reason: "played_streak", consecutive_played: 3 })],
    });

    await click((await openMenu(scope))("Apply 1 rotation hint"));
    expect(dialog()?.textContent).not.toContain("Guaranteed a seat");
    await click(button(document, "Cancel"));

    expect(dialog()).toBeNull();
    expect(onApplyRotationHints).not.toHaveBeenCalled();
  });

  it("says the lineup already matches the hints, and offers none before they load", async () => {
    const matching = await openMenu(await mount([row()], { rotation: [hint()] }));
    const item = matching("Lineup already matches the rotation hints");
    expect(item?.getAttribute("aria-disabled")).toBe("true");

    await openMenu(await mount([row()]));
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("rotation hint");
  });
});

describe("PickupLobbyPanel for a viewer", () => {
  it("shows who plays and how many, with nothing to press and no host warnings", async () => {
    const scope = await mount([member(1), member(2, { participation: "benched", roles: [] })], { canWrite: false });

    expect(names(scope)).toEqual(["P1", "P2"]);
    expect(reads(scope, "1 of 10 playing")).toBe(true);
    expect(scope.querySelector('[role="checkbox"], button:not([disabled])')).toBeNull();
    expect(scope.textContent).not.toMatch(/\d short/);
  });
});

describe("PickupLobbyPanel in Russian", () => {
  it("names the card, its count, the tick and the button in the reader's language", async () => {
    const scope = await mount([row()], { locale: "ru" });

    expect(title(scope)).toBe("Игроки");
    expect(reads(scope, "В игре 1 из 10")).toBe(true);
    expect(byLabel(scope, "Aria#1111: в игре")).not.toBeNull();
    expect(button(scope, "Собрать команды")).not.toBeNull();
  });
});
