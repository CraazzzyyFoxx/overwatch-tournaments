// @vitest-environment happy-dom
//
// Moving live people between Discord voices from a lobby's card:
//
//  1. a move or a return waits for a confirmation that names the mix and the lobby (or every lobby);
//  2. a lobby splits only with teams on screen and both team voices picked, and returns whatever it is doing, as long
//     as there is a general voice to return to; every lobby at once goes only when each has its voices, and splits
//     once any of them has teams;
//  3. a permission the bot lacks refuses what Discord would refuse, by name;
//  4. whatever stands in the way is said in the menu, with the way to the settings.
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CustomGame, CustomGameLobby, MixVoiceOptions } from "@/services/custom-game.service";

import { LobbyVoiceMenu } from "./LobbyVoiceMenu";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOVE = "Split into team voices";
const RETURN = "Return to the general voice";
const MOVE_ALL = "Split every lobby";
const RETURN_ALL = "Return every lobby";
const CONFIGURE = "Set up the channels";

const onMove = vi.fn();
const onReturn = vi.fn();
const onConfigure = vi.fn();

/** A lobby with teams on screen and both of its team voices picked. */
function lobby(overrides: Partial<CustomGameLobby> = {}): CustomGameLobby {
  return {
    lobby_index: 0,
    state: "ready",
    team1_voice_channel_id: "2",
    team2_voice_channel_id: "3",
    ...overrides
  } as CustomGameLobby;
}

function game(overrides: Partial<CustomGame> = {}): CustomGame {
  return {
    id: 3,
    name: "Thursday scrim",
    general_voice_channel_id: "1",
    lobbies: [lobby()],
    ...overrides
  } as CustomGame;
}

function options(overrides: Partial<MixVoiceOptions> = {}): MixVoiceOptions {
  return {
    category_id: "100",
    category_missing_permissions: null,
    general: [{ id: "1", name: "Waiting room", missing_permissions: null }],
    team: [
      { id: "2", name: "Alpha", missing_permissions: null },
      { id: "3", name: "Bravo", missing_permissions: null }
    ],
    error: null,
    ...overrides
  };
}

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

function click(node: Element | null | undefined) {
  if (!node) throw new Error("Expected a clickable node");
  return act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();
  });
}

const trigger = () => document.querySelector('[aria-label="Voice channels"]');
const menu = () => document.querySelector('[role="menu"]');
const dialog = () => document.querySelector('[role="alertdialog"]');

function item(name: string) {
  return (
    [...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent?.trim() === name) ?? null
  );
}

function enabled(name: string) {
  const node = item(name);
  if (!node) throw new Error(`Expected the menu item ${name}`);
  return node.getAttribute("aria-disabled") !== "true";
}

function answer(name: string) {
  return click([...(dialog()?.querySelectorAll("button") ?? [])].find((node) => node.textContent?.trim() === name));
}

/** The menu of the mix's first lobby, opened. */
async function open(current: CustomGame, props: Partial<ComponentProps<typeof LobbyVoiceMenu>> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <LobbyVoiceMenu
        game={current}
        lobby={current.lobbies[0]}
        options={options()}
        running={false}
        onMove={onMove}
        onReturn={onReturn}
        onConfigure={onConfigure}
        {...props}
      />
    );
  });
  if (trigger()) await click(trigger());
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("LobbyVoiceMenu", () => {
  it("is not offered in a community without a voice category", async () => {
    await open(game(), { options: options({ category_id: null }) });

    expect(trigger()).toBeNull();
  });

  it("splits one lobby once confirmed, naming the mix and the lobby", async () => {
    const second = lobby({ lobby_index: 1 });
    await open(game({ lobbies: [lobby(), second] }), { lobby: second });

    await click(item(MOVE));
    expect(onMove).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Split players into their team voices?");
    expect(dialog()?.textContent).toContain("Mix “Thursday scrim” · Lobby B");

    await answer("Split");
    expect(onMove.mock.calls).toEqual([[1]]);
  });

  it("returns one lobby once confirmed, and nobody when cancelled", async () => {
    await open(game());

    await click(item(RETURN));
    expect(dialog()?.textContent).toContain("Return everyone from the team voices");
    await answer("Cancel");
    expect(onReturn).not.toHaveBeenCalled();

    await click(trigger());
    await click(item(RETURN));
    await answer("Return");
    expect(onReturn.mock.calls).toEqual([[0]]);
  });

  it("offers a one-lobby mix no “every lobby”", async () => {
    await open(game());

    expect(item(MOVE)).not.toBeNull();
    expect(item(MOVE_ALL)).toBeNull();
    expect(item(RETURN_ALL)).toBeNull();
  });

  it("moves and returns every lobby at once, once confirmed", async () => {
    await open(game({ lobbies: [lobby(), lobby({ lobby_index: 1 })] }));
    await click(item(MOVE_ALL));
    expect(dialog()?.textContent).toContain("All lobbies");
    await answer("Split");
    expect(onMove.mock.calls).toEqual([[null]]);

    await click(trigger());
    await click(item(RETURN_ALL));
    await answer("Return");
    expect(onReturn.mock.calls).toEqual([[null]]);
  });

  it("holds every lobby back while one of them has no voices, and still moves its own", async () => {
    await open(game({ lobbies: [lobby(), lobby({ lobby_index: 1, team2_voice_channel_id: null })] }));

    expect([MOVE, RETURN, MOVE_ALL, RETURN_ALL].map(enabled)).toEqual([true, true, false, false]);
  });

  it.each([
    ["idle", false],
    ["draft_setup", false],
    ["draft_live", false],
    ["ready", true],
    ["pregame", true],
    ["live", true]
  ] as const)("in a lobby that is %s, splitting is open: %s, and returning always is", async (state, splits) => {
    await open(game({ lobbies: [lobby({ state })] }));

    expect([MOVE, RETURN].map(enabled)).toEqual([splits, true]);
  });

  it("splits every lobby once any of them has teams, and returns them all even when none has", async () => {
    const idle = lobby({ state: "idle" });
    await open(game({ lobbies: [idle, lobby({ lobby_index: 1, state: "live" })] }));

    expect([MOVE, MOVE_ALL, RETURN_ALL].map(enabled)).toEqual([false, true, true]);
  });

  it("splits no lobby while none has teams, and still returns everyone", async () => {
    await open(game({ lobbies: [lobby({ state: "idle" }), lobby({ lobby_index: 1, state: "draft_live" })] }));

    expect([MOVE_ALL, RETURN_ALL].map(enabled)).toEqual([false, true]);
  });

  it("asks for both team voices before it splits, and leads to where they are picked", async () => {
    await open(game({ lobbies: [lobby({ team2_voice_channel_id: null })] }));

    expect([MOVE, RETURN].map(enabled)).toEqual([false, false]);
    expect(menu()?.textContent).toContain("Pick a voice for both teams");

    await click(item(CONFIGURE));
    expect(onConfigure).toHaveBeenCalledTimes(1);
  });

  it("still splits without a general voice, and says why nobody can be returned", async () => {
    await open(game({ general_voice_channel_id: null }));

    expect([MOVE, RETURN].map(enabled)).toEqual([true, false]);
    expect(menu()?.textContent).toContain("Pick a general voice");
    expect(item(CONFIGURE)).not.toBeNull();
  });

  it("refuses the move Discord would refuse, and names the missing permission", async () => {
    await open(game(), {
      options: options({
        team: [
          { id: "2", name: "Alpha", missing_permissions: ["move_members"] },
          { id: "3", name: "Bravo", missing_permissions: null }
        ]
      })
    });

    expect([MOVE, RETURN].map(enabled)).toEqual([false, false]);
    expect(menu()?.textContent).toContain("The bot is missing permissions: Move members");
  });

  it("takes one move at a time", async () => {
    await open(game({ lobbies: [lobby(), lobby({ lobby_index: 1 })] }), { running: true });

    expect([MOVE, RETURN, MOVE_ALL, RETURN_ALL].map(enabled)).toEqual([false, false, false, false]);
  });

  it("offers no setup when nothing stands in the way", async () => {
    await open(game());

    expect(item(CONFIGURE)).toBeNull();
  });
});
