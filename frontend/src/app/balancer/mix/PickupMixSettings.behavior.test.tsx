// @vitest-environment happy-dom
//
// Everything a host sets once an evening. Every control writes on change, so what is pinned is the write itself:
//
//  1. signup asks two questions -- do players join on their own, and are they ticked at once -- over one stored mode;
//  2. the Discord button says what it will do, and a post's state or refusal is readable here and nowhere else;
//  3. a rule shows only for a step the preset takes, and a clock writes once, when its field is left;
//  4. what throws something away (a lobby, a post, the mix) asks first;
//  5. closing the sheet hands focus back to the button that opened it;
//  6. the start time alone waits for its button.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, useState, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { CustomGame, CustomGameDiscordPost } from "@/services/custom-game.service";
import { pressEnter } from "@/test/press-enter";

import { PickupMixSettings } from "./PickupMixSettings";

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
          preset("hero_targeted", "hero", false),
          preset("hero_anti_one_trick", "hero", true),
          // Bans on the ruleset's clock (none), then a pick on its own minute.
          preset("bans_pick", "hero", true, [step("ban"), step("pick", 60)]),
          // The players' own picks: one at a time in lineup order, or everyone at once.
          preset("turns_pick", "hero", true, [step("ban"), step("pick", null, "next")]),
          preset("each_pick", "hero", true, [step("ban"), step("pick", null, "each")]),
          preset("map_bracket", "map", false)
        ]
      })
    }
  };
});

const spies = {
  onOpenChange: vi.fn(),
  onSetSelfService: vi.fn(),
  onSetStart: vi.fn(),
  onPostSignup: vi.fn(),
  onDeleteDiscordPost: vi.fn(),
  onSetBanPreset: vi.fn(),
  onSetFearless: vi.fn(),
  onSetHeroClocks: vi.fn(),
  onSetHeroPickers: vi.fn(),
  onSetDraftSettings: vi.fn(),
  onSetPoints: vi.fn(async (_: number) => {}),
  onLobbyCountChange: vi.fn(),
  onOpenAccess: vi.fn(),
  onCloseMix: vi.fn()
};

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

type SettingsProps = Partial<ComponentProps<typeof PickupMixSettings>>;

/** The sheet, open; Radix portals it to `document.body`. */
async function mount(currentGame: CustomGame, props: SettingsProps = {}) {
  await render(<Settings game={currentGame} {...props} />);
}

function Settings({ game: currentGame, ...props }: SettingsProps & { game: CustomGame }) {
  return (
    <PickupMixSettings
      open
      game={currentGame}
      showsRoles
      savingSelfService={false}
      savingStart={false}
      postingSignup={false}
      deletingDiscordPost={false}
      savingBanPreset={false}
      savingDraftSettings={false}
      settingLobbyCount={false}
      voice={null}
      closingMix={false}
      deleting={false}
      {...spies}
      {...props}
    />
  );
}

async function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NextIntlClientProvider locale="en" messages={messages}>
          {node}
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await tick();
  });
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

/** One answer of a labelled question; `null` when the question or the answer is not there. */
function radio(group: string, name: string) {
  return (
    [...document.querySelectorAll(`[role="radiogroup"][aria-label="${group}"] [role="radio"]`)].find(
      (node) => node.textContent?.trim() === name
    ) ?? null
  );
}

function labelled<E extends HTMLElement = HTMLElement>(name: string) {
  return document.querySelector<E>(`[aria-label="${name}"]`);
}

function dialog() {
  return document.querySelector('[role="alertdialog"]');
}

/** Types into a clock and leaves the field, the way a host commits one. */
async function leaveClock(name: string, value: string) {
  const field = labelled<HTMLInputElement>(name);
  if (!field) throw new Error(`Expected the clock ${name}`);
  await act(async () => {
    field.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await tick();
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("PickupMixSettings signup", () => {
  const SELF = "Players join on their own";
  const WHERE = "New players get ticked";

  it("opens a closed mix with new players in play", async () => {
    await mount(game({ self_signup: "closed" }));

    // Where a new player lands means nothing while nobody can join.
    expect(labelled(WHERE)).toBeNull();
    expect(document.body.textContent).toContain("Only the host adds players.");

    await click(radio(SELF, "Yes"));

    expect(spies.onSetSelfService.mock.calls).toEqual([[{ self_signup: "pool" }]]);
  });

  it("moves an open signup between ticked at once and ticked by the host", async () => {
    await mount(game({ self_signup: "pool" }));

    expect(radio(SELF, "Yes")?.getAttribute("aria-checked")).toBe("true");
    expect(radio(WHERE, "At once")?.getAttribute("aria-checked")).toBe("true");

    await click(radio(WHERE, "By me"));

    expect(spies.onSetSelfService.mock.calls).toEqual([[{ self_signup: "benched" }]]);
  });

  it("closes an open signup, wherever it was landing", async () => {
    await mount(game({ self_signup: "benched" }));

    await click(radio(SELF, "No"));

    expect(spies.onSetSelfService.mock.calls).toEqual([[{ self_signup: "closed" }]]);
  });

  it("does not re-send the answers the mix already has", async () => {
    await mount(game({ self_signup: "benched" }));

    // "Yes" again would otherwise reset the host's own ticking to "at once".
    await click(radio(SELF, "Yes"));
    await click(radio(WHERE, "By me"));

    expect(spies.onSetSelfService).not.toHaveBeenCalled();
  });

  it("writes the role-edit switch on its own", async () => {
    await mount(game({ self_role_edit: false }));

    await click(labelled("Players edit their own roles"));

    expect(spies.onSetSelfService.mock.calls).toEqual([[{ self_role_edit: true }]]);
  });

  it("offers no role-edit switch in a game with one role", async () => {
    await mount(game(), { showsRoles: false });

    expect(document.body.textContent).not.toContain("Players edit their own roles");
  });
});

describe("PickupMixSettings start time", () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(19, 0, 0, 0);

  async function typeTime(value: string) {
    const field = document.querySelector<HTMLInputElement>("#pickup-start-time");
    if (!field) throw new Error("Expected the time field");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("is saved with its button, as one instant, and only once it differs", async () => {
    await mount(game({ starts_at: tomorrow.toISOString() }));
    expect(byName(document, "Save time")).toBeNull();

    await typeTime("20:30");
    expect(spies.onSetStart).not.toHaveBeenCalled();
    await click(byName(document, "Save time"));

    const half = new Date(tomorrow);
    half.setHours(20, 30);
    expect(spies.onSetStart.mock.calls).toEqual([[half.toISOString()]]);

    await typeTime("19:00");
    expect(byName(document, "Save time")).toBeNull();
  });

  it("is taken away with null", async () => {
    await mount(game({ starts_at: tomorrow.toISOString() }));

    await click(labelled("Remove time"));
    await click(byName(document, "Remove time"));

    expect(spies.onSetStart.mock.calls).toEqual([[null]]);
  });

  it("takes a compact time on Enter, and saves none while the text is not a time", async () => {
    await mount(game({ starts_at: tomorrow.toISOString() }));
    const enter = () => pressEnter(document.querySelector<HTMLInputElement>("#pickup-start-time")!);

    await typeTime("2030");
    await enter();
    expect(byName(document, "Save time")).not.toBeNull();

    await typeTime("2575");
    await enter();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Enter a time as HH:MM");
    await click(byName(document, "Save time"));
    expect(spies.onSetStart).not.toHaveBeenCalled();
  });

  it("does not call a start that has come a mistake, nor promise a reminder it may not have", async () => {
    await mount(game({ starts_at: "2026-01-02T19:00:00+00:00" }));
    expect(document.body.textContent).not.toContain("This time has passed");
    expect(document.body.textContent).toContain("In your time zone");
    expect(document.body.textContent).not.toContain("reminder");
  });
});

// The bot answers asynchronously, so this is how a host learns a post landed -- or why it did not.
describe("PickupMixSettings Discord", () => {
  const status = () => document.querySelector('[role="status"]')?.textContent;
  const list = () => labelled("All posts");

  it("names the button after what it does: a closed mix is opened into the pool", async () => {
    await mount(game({ self_signup: "closed" }));

    expect(document.body.textContent).toContain("Signup is closed; posting opens it.");
    await click(byName(document, "Open signup & post"));

    expect(spies.onPostSignup).toHaveBeenCalledWith("pool");
  });

  it("posts in the mode the mix is in", async () => {
    await mount(game({ self_signup: "benched" }));

    expect(status()).toBe("Not posted");
    await click(byName(document, "Post signup"));

    expect(spies.onPostSignup).toHaveBeenCalledWith("benched");
  });

  it("calls a post over a live one a re-post, and says it replaces it", async () => {
    await mount(game({ self_signup: "pool", discord_posts: [post()] }));

    expect(byName(document, "Post signup")).toBeNull();
    expect(document.body.textContent).toContain("The current post is deleted");
    await click(byName(document, "Re-post signup"));

    expect(spies.onPostSignup).toHaveBeenCalledWith("pool");
  });

  it("offers a plain post again once the last one failed, with Discord's reason", async () => {
    await mount(
      game({ self_signup: "pool", discord_posts: [post({ status: "failed", error: "Missing Permissions" })] })
    );

    expect(status()).toContain("Missing Permissions. Check the bot's permissions");
    expect(byName(document, "Post signup")).not.toBeNull();
  });

  it("tells the host a lost post never reached Discord", async () => {
    await mount(game({ discord_posts: [post({ status: "lost" })] }));

    expect(status()).toContain("Never reached Discord");
    expect(status()).toContain("Post it again.");
  });

  it("says why there is no post button without a mix channel", async () => {
    await mount(
      game({
        self_signup: "pool",
        settings: { points_per_win: 0, rating_mode: "points", team_names: {}, workspace_discord_channel_id: null }
      })
    );

    expect(byName(document, "Post signup")).toBeNull();
    expect(document.body.textContent).toContain("This community has no mix channel in Discord");
  });

  it("reads the newest signup post, not an older one or a lineup card", async () => {
    await mount(
      game({
        discord_posts: [
          post({ id: 1, status: "failed", error: "Missing Permissions" }),
          post({ id: 2, status: "posted" }),
          post({ id: 3, slot: "lineup:0:1", kind: "mix.lineup", status: "pending" })
        ]
      })
    );

    expect(status()).toBe("Posted");
  });

  it("lists no posts while the mix has none", async () => {
    await mount(game({ discord_posts: [] }));

    expect(list()).toBeNull();
  });

  it("lists every post, lineup cards by lobby and game, each with its link or its state", async () => {
    const url = "https://discord.com/channels/1/2/3";
    await mount(
      game({
        lobby_count: 2,
        discord_posts: [post({ id: 1, url }), post({ id: 2, slot: "lineup:1:3", kind: "mix.lineup", status: "pending" })]
      })
    );

    const rows = [...(list()?.querySelectorAll("li") ?? [])];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Signup post");
    expect(rows[0].querySelector("a")?.getAttribute("href")).toBe(url);
    expect(rows[1].textContent).toContain("Lineup · Lobby B · Game 3");
    expect(rows[1].textContent).toContain("Posting…");
    expect(rows[1].querySelector("a")).toBeNull();
  });

  it("drops the lobby letter when the mix runs one lobby", async () => {
    await mount(game({ discord_posts: [post({ slot: "lineup:0:2", kind: "mix.lineup" })] }));

    expect(list()?.textContent).toContain("Lineup · Game 2");
  });

  it("deletes a post only after the host confirms", async () => {
    await mount(
      game({ discord_posts: [post({ id: 41 }), post({ id: 42, slot: "lineup:0:1", kind: "mix.lineup" })] })
    );

    await click(labelled("Delete “Lineup · Game 1” from Discord"));
    expect(spies.onDeleteDiscordPost).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("“Lineup · Game 1” is removed");

    await click(byName(document, "Delete post"));
    expect(spies.onDeleteDiscordPost).toHaveBeenCalledWith(42);
  });

  it("cannot delete a post that is already being deleted", async () => {
    await mount(game({ discord_posts: [post({ status: "deleting" })] }));

    expect(labelled<HTMLButtonElement>("Delete “Signup post” from Discord")?.disabled).toBe(true);
  });
});

describe("PickupMixSettings points per match", () => {
  it("edits the number here too, and Escape leaves the edit, not the panel", async () => {
    await mount(game());
    await click(byName(document, "Turn on"));
    const field = document.querySelector<HTMLInputElement>("form input");
    expect(field?.value).toBe("50");

    await act(async () => {
      field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.querySelector("form input")).toBeNull();
    expect(spies.onOpenChange).not.toHaveBeenCalled();

    await click(byName(document, "Turn on"));
    await act(async () => document.querySelector("form")?.requestSubmit());
    expect(spies.onSetPoints.mock.calls).toEqual([[50]]);
  });

  it("makes room for the account settings", async () => {
    await mount(
      game({
        settings: { points_per_win: 0, rating_mode: "ranker", team_names: {}, workspace_discord_channel_id: null }
      })
    );

    await click(byName(document, "Account settings, Mixes"));
    expect(spies.onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("PickupMixSettings match rules", () => {
  const BAN = "Ban clock, seconds";
  const PICK = "Pick clock, seconds";

  it("offers the bans a mix of its game may play, on the mix's own", async () => {
    await mount(game({ hero_ban_preset: "hero_anti_one_trick" }));
    const select = labelled("Hero bans");

    expect(select?.textContent?.trim()).toBe("Anti-one-trick (tournament)");
    await click(select);
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map((node) => node.textContent?.trim())).toEqual([
      "No bans",
      "Classic: one ban each",
      "Anti-one-trick (tournament)",
      "bans_pick",
      "turns_pick",
      "each_pick"
    ]);
  });

  it("offers Fearless only over a preset", async () => {
    await mount(game({ hero_ban_preset: null }));
    expect(labelled("Fearless")).toBeNull();

    await mount(game({ hero_ban_preset: "hero_classic" }));
    await click(labelled("Fearless"));

    expect(spies.onSetFearless).toHaveBeenCalledWith(true);
  });

  it("writes each clock once, when its field is left", async () => {
    await mount(game({ hero_ban_preset: "bans_pick", hero_ban_seconds: 20 }));
    const [ban, pick] = [labelled<HTMLInputElement>(BAN), labelled<HTMLInputElement>(PICK)];
    expect([ban?.value, pick?.value, pick?.placeholder]).toEqual(["20", "", "60"]);

    await leaveClock(BAN, "20");
    await leaveClock(PICK, "45");
    await leaveClock(BAN, "");

    // An untouched field writes nothing; an emptied one hands its clock back to the preset.
    expect(spies.onSetHeroClocks.mock.calls).toEqual([[{ hero_pick_seconds: 45 }], [{ hero_ban_seconds: null }]]);
  });

  it("offers no pick clock over a preset that only bans", async () => {
    await mount(game({ hero_ban_preset: "hero_classic" }));

    expect(labelled(BAN)).not.toBeNull();
    expect(labelled(PICK)).toBeNull();
  });

  it("writes who picks the heroes once it changes", async () => {
    await mount(game({ hero_ban_preset: "turns_pick", hero_captains_only: true }));

    await click(radio("Pick order", "Free"));
    await click(radio("Who picks heroes", "Captains only"));

    expect(spies.onSetHeroPickers.mock.calls).toEqual([[{ hero_free_order: true }]]);
  });

  it("offers no pick order over a preset whose players pick at once", async () => {
    await mount(game({ hero_ban_preset: "each_pick" }));

    expect(labelled("Pick order")).toBeNull();
    expect(labelled("Who picks heroes")).not.toBeNull();
  });

  it("switches the mix to a captain draft", async () => {
    await mount(game({ team_formation: "balance", draft_pick_seconds: 60 }));

    await click(labelled("Teams"));
    await click([...document.querySelectorAll('[role="option"]')].find((node) => node.textContent === "Captain draft"));

    expect(spies.onSetDraftSettings.mock.calls).toEqual([[{ team_formation: "draft", draft_pick_seconds: 60 }]]);
  });

  it("writes the draft's clock when its field is left", async () => {
    await mount(game({ team_formation: "draft", draft_pick_seconds: 60 }));

    await leaveClock("Draft pick clock, seconds", "90");

    expect(spies.onSetDraftSettings.mock.calls).toEqual([[{ team_formation: "draft", draft_pick_seconds: 90 }]]);
  });
});

describe("PickupMixSettings lobbies", () => {
  it("opens another lobby at once, with nothing to confirm", async () => {
    await mount(game({ lobby_count: 1 }));

    await click(radio("Lobbies", "2"));

    expect(spies.onLobbyCountChange).toHaveBeenCalledWith(2);
    expect(dialog()).toBeNull();
  });

  it("asks before dropping lobbies, naming the ones that go with their matchups", async () => {
    await mount(game({ lobby_count: 4 }));

    await click(radio("Lobbies", "2"));
    expect(spies.onLobbyCountChange).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Lobby C, Lobby D: teams and matchups are deleted");

    await click(byName(document, "Close Lobby C, Lobby D"));
    expect(spies.onLobbyCountChange).toHaveBeenCalledWith(2);
  });

  it("drops nothing when the confirm is cancelled", async () => {
    await mount(game({ lobby_count: 4 }));

    await click(radio("Lobbies", "3"));
    await click(byName(document, "Cancel"));

    expect(spies.onLobbyCountChange).not.toHaveBeenCalled();
    expect(radio("Lobbies", "4")?.getAttribute("aria-checked")).toBe("true");
  });
});

describe("PickupMixSettings focus", () => {
  function Page() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open them
        </button>
        <Settings game={game()} open={open} onOpenChange={setOpen} />
      </>
    );
  }

  it("goes back to the button that opened the settings when Escape closes them", async () => {
    await render(<Page />);
    const opener = byName(document, "Open them");
    // A dispatched click does not move focus the way a real one does.
    opener?.focus();
    await click(opener);
    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet?.contains(document.activeElement)).toBe(true);

    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await tick();
    });
    await act(tick);

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe("PickupMixSettings hosts and the end of the mix", () => {
  it("names everyone who hosts, and leads to changing them", async () => {
    await mount(game({ co_hosts: [{ user_id: 5, display_name: "Karin" }] as CustomGame["co_hosts"] }));

    expect(document.body.textContent).toContain("Host, Karin");
    await click(byName(document, "Change"));

    expect(spies.onOpenAccess).toHaveBeenCalledTimes(1);
  });

  it("closes the mix only after confirming, and the settings with it", async () => {
    await mount(game());

    await click(byName(document, "Close mix"));
    expect(spies.onCloseMix).not.toHaveBeenCalled();

    await click(byName(document, "Yes, close mix"));
    expect(spies.onCloseMix).toHaveBeenCalledTimes(1);
    expect(spies.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers delete only to an admin, and only after confirming", async () => {
    await mount(game());
    expect(byName(document, "Delete mix")).toBeNull();

    const onDeleteMix = vi.fn();
    await mount(game(), { onDeleteMix });
    await click(byName(document, "Delete mix"));
    expect(onDeleteMix).not.toHaveBeenCalled();

    await click(byName(document, "Delete permanently"));
    expect(onDeleteMix).toHaveBeenCalledTimes(1);
  });
});
