// @vitest-environment happy-dom
//
// The header is the mix in one line: its name, the facts of the evening and what there is to do. Pinned here:
//
//  1. a viewer reads the facts as text; a host presses any of them to open the settings, and alone reads where the
//     Discord post stands;
//  2. the rules name only what the host moved off its default;
//  3. Join, and the delete of an admin who does not host the mix.
//
// What the settings themselves do lives in `PickupMixSettings.behavior.test.tsx`.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { CustomGame, CustomGameDiscordPost } from "@/services/custom-game.service";

import { PickupMixHeader } from "./PickupMixHeader";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The server's catalog for the mix's game, with the `mix_eligible` flag it computes.
vi.mock("@/services/pickBan.service", () => {
  const step = (action: string, timer_seconds: number | null = null, member?: string) => ({
    action,
    timer_seconds,
    member
  });
  const preset = (id: string, kind: "hero" | "map", mix_eligible: boolean, steps: unknown[] = []) => ({
    id,
    kind,
    modes: ["pool"],
    first_ban_rotation: null,
    ruleset: { version: 2, timer_seconds: null, on_timeout: "random_fill", phases: steps.length ? [{ steps }] : [] },
    mix_eligible
  });
  return {
    default: {
      getRulesCatalog: async () => ({
        leaves: [],
        constraints: [],
        groups: { hero: [], map: [] },
        presets: [
          preset("hero_classic", "hero", true, [step("ban")]),
          preset("bans_pick", "hero", true, [step("ban"), step("pick", 60)]),
          preset("turns_pick", "hero", true, [step("ban"), step("pick", null, "next")])
        ]
      })
    }
  };
});

const onOpenSettings = vi.fn();
const onDeleteMix = vi.fn();
const onRename = vi.fn();

function game(overrides: Partial<CustomGame> = {}): CustomGame {
  return {
    id: 12,
    workspace_id: 7,
    discipline: "overwatch",
    host_user_id: 9,
    co_hosts: [],
    host_display_name: "Host",
    name: "Thursday scrim",
    status: "balanced",
    created_at: "2026-01-01T00:00:00Z",
    lobby_count: 1,
    lobbies: [],
    matches_count: 0,
    last_match_at: null,
    self_signup: "closed",
    self_role_edit: false,
    team_formation: "balance",
    draft_pick_seconds: 60,
    hero_ban_preset: null,
    hero_fearless: false,
    hero_ban_seconds: null,
    hero_pick_seconds: null,
    hero_free_order: false,
    hero_captains_only: false,
    settings: { points_per_win: 0, rating_mode: "points", team_names: {}, workspace_discord_channel_id: "555" },
    ...overrides
  } as CustomGame;
}

function post(overrides: Partial<CustomGameDiscordPost> = {}): CustomGameDiscordPost {
  return {
    id: 1,
    slot: "signup",
    kind: "mix.signup",
    status: "posted",
    url: null,
    error: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

async function mount(currentGame: CustomGame, props: Partial<ComponentProps<typeof PickupMixHeader>> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <PickupMixHeader
            canWrite
            game={currentGame}
            community={null}
            onRename={onRename}
            onOpenSettings={onOpenSettings}
            join={null}
            {...props}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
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
  return [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === name) ?? null;
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("PickupMixHeader", () => {
  it("lets a host rename the mix, trimmed, and a viewer not at all", async () => {
    expect((await mount(game(), { canWrite: false })).querySelector('[aria-label="Edit mix name"]')).toBeNull();

    onRename.mockResolvedValue(undefined);
    const scope = await mount(game());
    await click(scope.querySelector('[aria-label="Edit mix name"]'));
    const input = scope.querySelector<HTMLInputElement>('input[aria-label="mix name"]');
    if (!input) throw new Error("Expected the name input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "  Friday scrim ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await tick();
    });

    expect(onRename).toHaveBeenCalledWith("Friday scrim");
  });

  it("gives a viewer the facts as text, without Discord and without a way into the settings", async () => {
    const scope = await mount(game({ discord_posts: [post()] }), { canWrite: false });

    expect(scope.textContent).toContain("Thursday scrim");
    expect(scope.textContent).toContain("hosted by Host");
    expect(scope.textContent).toContain("Signup closed");
    expect(scope.textContent).toContain("No bans");
    expect(scope.textContent).not.toContain("Discord");
    expect(scope.querySelectorAll("button")).toHaveLength(0);
  });

  it.each(["Signup closed", "Not posted to Discord", "No bans", "Settings"])(
    "opens the settings for a host from “%s”",
    async (name) => {
      await click(byName(await mount(game()), name));

      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    }
  );

  it("tells a viewer when it starts, and gives a host the way to set it", async () => {
    const starts_at = "2027-01-02T16:00:00Z";
    const viewer = await mount(game({ starts_at }), { canWrite: false });
    // It reads the same once the hour has come and nobody has begun.
    expect(viewer.textContent).toMatch(/scheduled for Sat, January 2/);
    expect(viewer.querySelectorAll("button")).toHaveLength(0);
    expect((await mount(game(), { canWrite: false })).textContent).not.toContain("start time");

    await click(byName(await mount(game()), "No start time"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    const over = await mount(game({ starts_at, status: "completed" }), { canWrite: false });
    expect(over.textContent).not.toContain("scheduled");
  });

  it.each([
    ["closed", "Signup closed"],
    ["pool", "Signup open"],
    ["benched", "Signup open"]
  ] as const)("reads a %s signup as “%s”", async (self_signup, copy) => {
    expect((await mount(game({ self_signup }), { canWrite: false })).textContent).toContain(copy);
  });

  it.each([
    ["completed", "Mix is over"],
    ["cancelled", "Mix cancelled"]
  ] as const)("says a %s mix is finished instead of whether signup is open", async (status, copy) => {
    const scope = await mount(game({ status, self_signup: "pool" }), { canWrite: false });

    expect(scope.textContent).toContain(copy);
    expect(scope.textContent).not.toContain("Signup");
  });

  it.each([
    ["pending", "Posting to Discord"],
    ["posted", "Posted to Discord"],
    ["failed", "Discord post failed"],
    ["deleting", "Leaving Discord"],
    ["lost", "Never reached Discord"]
  ] as const)("tells a host the signup post is %s", async (status, copy) => {
    expect(byName(await mount(game({ discord_posts: [post({ status })] })), copy)).not.toBeNull();
  });

  it("reads the newest signup post, not an older one or a lineup card", async () => {
    const scope = await mount(
      game({
        discord_posts: [
          post({ id: 1, status: "failed" }),
          post({ id: 2, status: "posted" }),
          post({ id: 3, slot: "lineup:0:1", kind: "mix.lineup", status: "pending" })
        ]
      })
    );

    expect(byName(scope, "Posted to Discord")).not.toBeNull();
  });
});

describe("PickupMixHeader rules", () => {
  /** The host's rules fact, whole: it is the last one of the line. */
  const rules = async (overrides: Partial<CustomGame>) =>
    [...(await mount(game(overrides))).querySelectorAll("button")].at(-2)?.textContent;

  it("names the preset alone while everything else is on its default", async () => {
    expect(await rules({ hero_ban_preset: "hero_classic" })).toBe("Classic: one ban each");
  });

  it("adds what the host changed: the draft, Fearless, their own clock, who picks", async () => {
    expect(await rules({ hero_ban_preset: "hero_classic", team_formation: "draft", hero_fearless: true })).toBe(
      "Classic: one ban each · Captain draft · Fearless"
    );
    expect(await rules({ hero_ban_preset: "bans_pick", hero_ban_seconds: 20 })).toBe("bans_pick · ban 20 s");
    expect(await rules({ hero_ban_preset: "turns_pick", hero_free_order: true, hero_captains_only: true })).toBe(
      "turns_pick · free pick order · captains pick"
    );
  });

  it("leaves out what is saved but the preset never plays", async () => {
    expect(await rules({ hero_ban_preset: null, hero_fearless: true })).toBe("No bans");
    expect(
      await rules({
        hero_ban_preset: "hero_classic",
        hero_pick_seconds: 45,
        hero_free_order: true,
        hero_captains_only: true
      })
    ).toBe("Classic: one ban each");
  });
});

describe("PickupMixHeader actions", () => {
  it("joins on a press, and not twice while the first is on its way", async () => {
    const onJoin = vi.fn();
    const ready = await mount(game(), { canWrite: false, join: { onJoin, pending: false } });
    await click(byName(ready, "Join this mix"));
    expect(onJoin).toHaveBeenCalledTimes(1);

    const pending = await mount(game(), { canWrite: false, join: { onJoin, pending: true } });
    expect(byName(pending, "Join this mix")?.disabled).toBe(true);
  });

  it("deletes for an admin who does not host the mix, only after confirming", async () => {
    const scope = await mount(game(), { canWrite: false, onDeleteMix });

    await click(scope.querySelector('[aria-label="Delete mix"]'));
    expect(onDeleteMix).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Thursday scrim");

    await click(byName(document, "Delete permanently"));
    expect(onDeleteMix).toHaveBeenCalledTimes(1);
  });

  it("leaves a hosting admin's delete to the settings", async () => {
    expect((await mount(game(), { onDeleteMix })).querySelector('[aria-label="Delete mix"]')).toBeNull();
  });
});
