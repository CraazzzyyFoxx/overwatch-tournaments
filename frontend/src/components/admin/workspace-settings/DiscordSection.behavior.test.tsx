// @vitest-environment happy-dom
//
// The Discord settings page. What is pinned here:
//  1. only servers this account can MANAGE are offered — the rest would be a
//     guaranteed 403 dressed up as a choice — and picking one posts that
//     guild id, never a typed snowflake (the field is gone from the PATCH);
//  2. 403, 409 and 503 are three different problems with three different
//     fixes, so they must not collapse into one "could not link" message, and
//     the picker says them: no toast on top;
//  3. no administered server is not an error: it almost always means the
//     Discord account is not linked, and the fix is one screen away;
//  4. a linked server can be unlinked, but only after a confirmation — it
//     takes Boosty roles and match-log channels offline;
//  5. the bound card shows who owns the Discord server, with their avatar, and
//     marks nothing while the server is verified and the bot is in it;
//  6. tournament announcements and mixes are drafts saved through one save
//     bar, the announcement body always the whole form the RPC takes, the
//     channel a STRING id; a refusal says which one;
//  7. with two games or more each game can have its own channel: the whole map
//     is saved, clearing a game drops its key, a game switched off keeps its.
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";
import { DescribedErrors } from "@/test/described-errors";
import type { DiscordChannelsResponse } from "@/types/discord.types";
import type { NotificationWorkspaceConfig } from "@/types/notification.types";
import type { ManageableDiscordGuild, Workspace } from "@/types/workspace.types";
import { DiscordSection } from "./DiscordSection";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getById = vi.fn();
const myDiscordGuilds = vi.fn();
const verifyDiscordGuild = vi.fn();
const clearDiscordGuild = vi.fn();
const getDiscordGuildInfo = vi.fn();
const getDiscordChannels = vi.fn();
const getWorkspaceBalancerConfig = vi.fn();
const upsertWorkspaceBalancerConfig = vi.fn();
const workspaceConfig = vi.fn();
const updateWorkspaceConfig = vi.fn();

vi.mock("@/services/workspace.service", () => ({
  default: {
    getById: (...args: unknown[]) => getById(...args),
    update: vi.fn(),
    myDiscordGuilds: (...args: unknown[]) => myDiscordGuilds(...args),
    verifyDiscordGuild: (...args: unknown[]) => verifyDiscordGuild(...args),
    clearDiscordGuild: (...args: unknown[]) => clearDiscordGuild(...args),
    getDiscordGuildInfo: (...args: unknown[]) => getDiscordGuildInfo(...args),
    getDiscordChannels: (...args: unknown[]) => getDiscordChannels(...args)
  }
}));

vi.mock("@/services/notification.service", () => ({
  default: {
    workspaceConfig: (...args: unknown[]) => workspaceConfig(...args),
    updateWorkspaceConfig: (...args: unknown[]) => updateWorkspaceConfig(...args)
  }
}));

vi.mock("@/services/discipline.service", async () => (await import("@/test/discipline-metadata")).disciplineServiceMock);

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    isLoaded: true,
    isSuperuser: true,
    isWorkspaceAdmin: () => true,
    canAccessPermission: () => true
  })
}));

vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    apiError: vi.fn(),
    dismissFailures: vi.fn()
  },
  showFailure: vi.fn()
}));

const fetchWorkspaces = vi.fn();
vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (selector: (state: { fetchWorkspaces: () => void }) => unknown) =>
    selector({ fetchWorkspaces })
}));

// The invite link's application id is baked into the bundle at build time;
// here the module supplies it so the link renders at all.
vi.mock("@/config/site", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/site")>()),
  DISCORD_CLIENT_ID: "1400000000000000000"
}));
vi.mock("@/services/balancer-admin.service", () => ({
  default: {
    getWorkspaceBalancerConfig: (...args: unknown[]) => getWorkspaceBalancerConfig(...args),
    upsertWorkspaceBalancerConfig: (...args: unknown[]) => upsertWorkspaceBalancerConfig(...args)
  }
}));

// The real picker is a popover over a Discord channel fetch; the page only
// needs a control that emits an id of the asked-for type (the category "10"
// for a voice category, a text channel otherwise) and one that clears it, told
// apart by their accessible names.
vi.mock("@/components/discord/DiscordChannelSelect", () => ({
  DiscordChannelSelect: ({
    id,
    value,
    onChange,
    ariaLabel,
    noneLabel,
    type
  }: {
    id?: string;
    value: string;
    onChange: (id: string) => void;
    ariaLabel: string;
    noneLabel?: string;
    type?: "text" | "category";
  }) => (
    <>
      <button
        type="button"
        id={id}
        aria-label={ariaLabel}
        data-value={value}
        onClick={() => onChange(type === "category" ? "10" : "555555555555555555")}
      >
        Pick channel
      </button>
      <button type="button" aria-label={`${ariaLabel} · ${noneLabel}`} onClick={() => onChange("")}>
        Clear channel
      </button>
    </>
  )
}));

// Radix's Select and Checkbox reach for pointer-capture APIs happy-dom does
// not implement; without these the listbox never opens.
for (const [name, value] of Object.entries({
  hasPointerCapture: () => false,
  setPointerCapture: () => undefined,
  releasePointerCapture: () => undefined,
  scrollIntoView: () => undefined
})) {
  if (!(name in Element.prototype)) {
    Object.defineProperty(Element.prototype, name, { value, writable: true });
  }
}

// One category with two voices in it, and a third voice that belongs elsewhere.
const CHANNELS: DiscordChannelsResponse = {
  guild_id: "222222222222222222",
  channels: [
    {
      id: "10",
      name: "Mixes",
      type: "category",
      category_id: null,
      category_name: null,
      position: 0,
      missing_permissions: []
    },
    {
      id: "1",
      name: "Lobby",
      type: "voice",
      category_id: "10",
      category_name: "Mixes",
      position: 1,
      missing_permissions: []
    },
    {
      id: "2",
      name: "Team A",
      type: "voice",
      category_id: "10",
      category_name: "Mixes",
      position: 2,
      missing_permissions: ["move_members"]
    },
    {
      id: "3",
      name: "Elsewhere",
      type: "voice",
      category_id: "20",
      category_name: "Other",
      position: 3,
      missing_permissions: []
    }
  ]
};

const WORKSPACE: Workspace = {
  id: 7,
  slug: "owt",
  name: "Overwatch Tournaments",
  description: null,
  icon_url: null,
  is_active: true,
  is_hidden: false,
  timezone: "Europe/Moscow",
  branding_enabled: false,
  brand_primary: null,
  brand_secondary: null,
  brand_background: null,
  brand_surface: null,
  brand_accent: null,
  brand_foreground: null,
  brand_muted: null,
  brand_border: null,
  brand_ring: null,
  brand_destructive: null,
  subdomain: "owt",
  seo_title: null,
  seo_description: null,
  custom_domain: null,
  custom_domain_verified_at: null,
  custom_domain_verification_token: null,
  discord_guild_id: null,
  discord_guild_verified_at: null,
  verification_status: "unverified",
  disciplines_enabled: ["overwatch"],
  default_division_grid_versions: {},
  effective_division_grid_versions: {},
  newcomer_scope: "global"
};

const GUILDS: ManageableDiscordGuild[] = [
  {
    guild_id: "111111111111111111",
    name: "Owned Server",
    icon_url: "https://cdn.discordapp.com/icons/111/aaa.png",
    owner: true,
    can_manage: true
  },
  {
    guild_id: "222222222222222222",
    name: "Managed Server",
    icon_url: null,
    owner: false,
    can_manage: true
  },
  { guild_id: "333333333333333333", name: "Just A Member", owner: false, can_manage: false }
];

const BOUND: Workspace = {
  ...WORKSPACE,
  discord_guild_id: "222222222222222222",
  discord_guild_verified_at: "2026-09-01T12:00:00Z"
};

let container: HTMLDivElement;
let root: Root;

async function settle(times = 4) {
  for (let turn = 0; turn < times; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function render() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({
            mutationCache: new MutationCache(mutationFailures),
            defaultOptions: { queries: { retry: false, gcTime: 0 } }
          })
        }
      >
        <DescribedErrors>
          <DiscordSection workspaceId={7} />
        </DescribedErrors>
      </QueryClientProvider>
    );
  });
  await settle();
}

async function click(node: Element | null | undefined) {
  expect(node).toBeTruthy();
  // Radix menus open on pointerdown, buttons act on click: send both.
  await act(async () => {
    node?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    node?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
}

function buttonIn(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
}

/** The section's one save bar: announcements and mixes are drafts until this. */
async function saveChanges() {
  await click(buttonIn(container, "Save changes"));
}

/** A voice's toggle in the general-voices group. */
function voiceToggle(name: string) {
  const group = container.querySelector('[role="group"][aria-label="General voices"]');
  return group ? buttonIn(group, name) : undefined;
}

function channelPicker(ariaLabel: string) {
  return container.querySelector(`button[aria-label="${ariaLabel}"]`);
}

function menuItem(text: string) {
  return [...document.querySelectorAll('[role="menuitem"]')].find(
    (node) => node.textContent?.trim() === text
  );
}

const NOTIFICATION_CONFIG: NotificationWorkspaceConfig = {
  workspace_id: 7,
  discord_guild_id: "222222222222222222",
  discord_channel_id: null,
  discord_channels: {},
  locale: "ru",
  broadcast_kinds: ["registration.opened", "check_in.opened"],
  broadcastable_kinds: ["registration.opened", "check_in.opened", "encounter.scheduled"]
};

const CONFIG_WITH_CATEGORY = {
  id: 3,
  workspace_id: 7,
  rank_delta_threshold: 500,
  rank_delta_hide_from_pool: true,
  mix_discord_channel_id: null,
  mix_discord_channels: {},
  mix_voice_category_id: "10",
  mix_general_voice_channel_ids: [],
  updated_by: null
};

beforeEach(() => {
  vi.mocked(notify.apiError).mockReset();
  fetchWorkspaces.mockReset();
  getById.mockReset().mockResolvedValue(WORKSPACE);
  myDiscordGuilds.mockReset().mockResolvedValue(GUILDS);
  verifyDiscordGuild.mockReset().mockResolvedValue(BOUND);
  clearDiscordGuild.mockReset().mockResolvedValue(WORKSPACE);
  getDiscordGuildInfo.mockReset().mockResolvedValue({
    guild_id: null,
    connected: false,
    name: null,
    icon_url: null,
    member_count: 0,
    owner_id: null,
    owner_name: null,
    owner_avatar_url: null
  });
  getWorkspaceBalancerConfig.mockReset().mockResolvedValue({
    id: 3,
    workspace_id: 7,
    rank_delta_threshold: 500,
    rank_delta_hide_from_pool: true,
    mix_discord_channel_id: null,
    mix_discord_channels: {},
    mix_voice_category_id: null,
    mix_general_voice_channel_ids: [],
    updated_by: null
  });
  getDiscordChannels.mockReset().mockResolvedValue(CHANNELS);
  upsertWorkspaceBalancerConfig.mockReset().mockResolvedValue({});
  workspaceConfig.mockReset().mockResolvedValue(NOTIFICATION_CONFIG);
  updateWorkspaceConfig
    .mockReset()
    .mockImplementation((_id: number, body: unknown) =>
      // Through JSON, like the wire: an undefined field is not sent at all.
      Promise.resolve({ ...NOTIFICATION_CONFIG, ...JSON.parse(JSON.stringify(body)) })
    );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("Workspace settings › Discord", () => {
  it("offers only the servers this account administers, and binds the one picked", async () => {
    await render();

    expect(container.textContent).toContain("Owned Server");
    expect(container.textContent).toContain("Managed Server");
    // Being in a server is not administering it; offering it would only ever
    // produce a 403.
    expect(container.textContent).not.toContain("Just A Member");

    const row = [...container.querySelectorAll("li")].find((node) =>
      node.textContent?.includes("Managed Server")
    );
    await click(buttonIn(row!, "Link this server"));

    expect(verifyDiscordGuild).toHaveBeenCalledWith(7, "222222222222222222");
    // Nothing about channels is read before there is a guild to read them from.
    expect(workspaceConfig).not.toHaveBeenCalled();
    expect(channelPicker("Announcement Discord channel")).toBeNull();
  });

  it("switches a linked workspace to another server from the Change server dialog", async () => {
    getById.mockResolvedValue(BOUND);
    await render();

    // The server list stays out of the page once a server is linked.
    expect(buttonIn(container, "Link this instead")).toBeUndefined();

    await click(buttonIn(container, "Change server"));
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Owned Server");

    await click(buttonIn(dialog!, "Link this instead"));

    expect(verifyDiscordGuild).toHaveBeenCalledWith(7, "111111111111111111");
  });

  it("says a claimed server is claimed, not that the account lost access", async () => {
    verifyDiscordGuild.mockRejectedValue(
      new ApiError(409, [
        {
          msg: "This Discord guild is already claimed by another workspace",
          code: "discord_guild_taken"
        }
      ])
    );
    await render();

    await click(buttonIn(container, "Link this server"));

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Another workspace already uses this Discord server");
    expect(alert?.textContent).not.toContain("do not manage");
    expect(notify.apiError).not.toHaveBeenCalled();
  });

  it("says the account lost access when Discord refuses, not that it is taken", async () => {
    verifyDiscordGuild.mockRejectedValue(
      new ApiError(403, [
        { msg: "discord_guild_not_administered", code: "discord_guild_not_administered" }
      ])
    );
    await render();

    await click(buttonIn(container, "Link this server"));

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("You do not manage this Discord server");
    expect(alert?.textContent).not.toContain("already uses");
  });

  it("asks for a re-link when Discord could not be asked for the account", async () => {
    verifyDiscordGuild.mockRejectedValue(
      new ApiError(403, [{ msg: "discord_relink_required", code: "discord_relink_required" }])
    );
    await render();

    await click(buttonIn(container, "Link this server"));

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Link Discord again");
    expect(alert?.textContent).not.toContain("do not manage");
  });

  it("separates a Discord outage from a refusal", async () => {
    verifyDiscordGuild.mockRejectedValue(
      new ApiError(503, [
        { msg: "Could not reach Discord for guild verification", code: "discord_unavailable" }
      ])
    );
    await render();

    await click(buttonIn(container, "Link this server"));

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("nothing was linked");
    expect(alert?.textContent).not.toContain("already uses");
    expect(alert?.textContent).not.toContain("do not manage");
  });

  it("sends an account with no administered server to account settings", async () => {
    myDiscordGuilds.mockResolvedValue([GUILDS[2]]);
    await render();

    expect(container.textContent).toContain("You do not administer any Discord server");
    expect(buttonIn(container, "Link this server")).toBeUndefined();
    const link = [...container.querySelectorAll("a")].find((node) =>
      node.textContent?.includes("Open account settings")
    );
    expect(link?.getAttribute("href")).toBe("/?settings=profile");
  });

  it("will not unlink a live server without a confirmation", async () => {
    getById.mockResolvedValue(BOUND);
    getDiscordGuildInfo.mockResolvedValue({
      guild_id: "222222222222222222",
      connected: true,
      name: "Managed Server",
      icon_url: "https://cdn.discordapp.com/icons/222/bbb.png",
      member_count: 48,
      owner_id: "99",
      owner_name: "Ada",
      owner_avatar_url: "https://cdn.discordapp.com/avatars/99/ada.png"
    });
    await render();

    expect(container.textContent).toContain("Owner · Ada");
    // A verified server with the bot in it is the healthy default: no marker.
    expect(container.textContent).not.toContain("Ownership not verified");
    expect(container.textContent).not.toContain("The bot is not in this server");

    await click(container.querySelector('button[aria-label="More server actions"]'));
    await click(menuItem("Unlink server"));

    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Unlink Discord server");
    expect(dialog?.textContent).toContain("Overwatch Tournaments");
    expect(clearDiscordGuild).not.toHaveBeenCalled();

    await click(buttonIn(dialog!, "Unlink server"));
    expect(clearDiscordGuild).toHaveBeenCalledWith(7);
  });

  // 6. binding a server proves ownership, NOT that the bot was ever invited to
  //    it — so a guild the bot cannot see must say so, and the invite link must
  //    carry that exact guild rather than ask the organiser to pick again.
  it("tells an organiser the bot is missing, and points the invite at the bound server", async () => {
    getById.mockResolvedValue(BOUND);
    getDiscordGuildInfo.mockResolvedValue({
      guild_id: "222222222222222222",
      connected: false,
      name: null,
      icon_url: null,
      member_count: 0,
      owner_id: null,
      owner_name: null,
      owner_avatar_url: null
    });
    await render();

    expect(container.textContent).toContain("The bot is not in this server");

    const invite = [...container.querySelectorAll("a")].find((node) =>
      node.getAttribute("href")?.startsWith("https://discord.com/oauth2/authorize")
    );
    const url = new URL(invite!.getAttribute("href")!);
    expect(url.searchParams.get("client_id")).toBe("1400000000000000000");
    expect(url.searchParams.get("guild_id")).toBe("222222222222222222");
    const permissions = Number(url.searchParams.get("permissions"));
    // The mix announcement is content + embed + file in ONE `channel.send`
    // (discord-service `post_message`), so Embed Links (1 << 14) and Attach
    // Files (1 << 15) are load-bearing: trim either and that post 403s with
    // nothing but a service log to show for it.
    expect(permissions & ((1 << 14) | (1 << 15))).toBe((1 << 14) | (1 << 15));
    // Manage Roles (1 << 28) is not ours to ask for — the bot only reads roles,
    // and an unearned bit on the consent screen is a reason to refuse it.
    expect(permissions & (1 << 28)).toBe(0);
  });

  // An unreachable Discord degrades to the same `connected: false`
  // (`_discord_lookup`), carrying an `error`. Reading that as "the bot is
  // missing" would send the organiser to re-invite a bot that is already there.
  it("does not blame the bot when Discord itself was unreachable", async () => {
    getById.mockResolvedValue(BOUND);
    getDiscordGuildInfo.mockResolvedValue({
      guild_id: "222222222222222222",
      connected: false,
      error: "discord-service unreachable"
    });
    await render();

    expect(container.textContent).not.toContain("The bot is not in this server");
    expect(container.textContent).toContain("Bot status unknown");
  });

  // 7. the mix announcement channel and the mix voice setup are workspace
  //    settings editable here -- and each save rewrites the whole blob, so
  //    neither may drop what the other owns.
  it("saves the mix channel without dropping the rank-delta config or the voice setup", async () => {
    getById.mockResolvedValue(BOUND);
    getWorkspaceBalancerConfig.mockResolvedValue({
      id: 3,
      workspace_id: 7,
      rank_delta_threshold: 500,
      rank_delta_hide_from_pool: true,
      mix_discord_channel_id: null,
      mix_discord_channels: {},
      mix_voice_category_id: "10",
      mix_general_voice_channel_ids: ["1"],
      updated_by: null
    });
    await render();

    await click(channelPicker("Mix Discord channel"));
    // Nothing is sent until the draft is saved.
    expect(upsertWorkspaceBalancerConfig).not.toHaveBeenCalled();
    await saveChanges();

    expect(upsertWorkspaceBalancerConfig).toHaveBeenCalledWith(7, {
      rank_delta_threshold: 500,
      rank_delta_hide_from_pool: true,
      mix_discord_channel_id: "555555555555555555",
      mix_voice_category_id: "10",
      mix_general_voice_channel_ids: ["1"]
    });
  });

  // 8. the voice category is where mixes move players; its voices split into
  //    the general ones players wait in and the rest, which are team voices.
  it("saves the picked voice category with no general voices yet", async () => {
    getById.mockResolvedValue(BOUND);
    await render();

    await click(channelPicker("Mix voice category"));
    await saveChanges();

    expect(upsertWorkspaceBalancerConfig).toHaveBeenCalledWith(7, {
      rank_delta_threshold: 500,
      rank_delta_hide_from_pool: true,
      mix_discord_channel_id: null,
      mix_voice_category_id: "10",
      mix_general_voice_channel_ids: []
    });
  });

  it("offers only the voices of the chosen category, and marks the ones the bot cannot move through", async () => {
    getById.mockResolvedValue(BOUND);
    getWorkspaceBalancerConfig.mockResolvedValue(CONFIG_WITH_CATEGORY);
    await render();

    expect(voiceToggle("Lobby")).toBeTruthy();
    expect(voiceToggle("Team A")).toBeTruthy();
    // A voice outside the category is not a mix voice: moving into it would
    // leave the category the rest of the mix lives in.
    expect(voiceToggle("Elsewhere")).toBeUndefined();
    expect(container.textContent).toContain("Missing on Team A: Move Members");
    expect(container.textContent).not.toContain("Lobby: ");
  });

  it("toggles a voice into the general list", async () => {
    getById.mockResolvedValue(BOUND);
    getWorkspaceBalancerConfig.mockResolvedValue(CONFIG_WITH_CATEGORY);
    await render();

    expect(voiceToggle("Lobby")?.getAttribute("aria-pressed")).toBe("false");
    await click(voiceToggle("Lobby"));
    expect(voiceToggle("Lobby")?.getAttribute("aria-pressed")).toBe("true");
    await saveChanges();

    expect(upsertWorkspaceBalancerConfig).toHaveBeenCalledWith(7, {
      rank_delta_threshold: 500,
      rank_delta_hide_from_pool: true,
      mix_discord_channel_id: null,
      mix_voice_category_id: "10",
      mix_general_voice_channel_ids: ["1"]
    });
  });

  it("offers the server's own catalogue of announced kinds, ticked as stored", async () => {
    getById.mockResolvedValue(BOUND);
    await render();

    const boxes = [...container.querySelectorAll('#announcements [role="checkbox"]')];
    expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "true", "false"]);
  });

  it("saves each announcement draft as the full body, the channel id a string", async () => {
    getById.mockResolvedValue(BOUND);
    await render();

    await click(channelPicker("Announcement Discord channel"));
    expect(updateWorkspaceConfig).not.toHaveBeenCalled();
    await saveChanges();
    expect(updateWorkspaceConfig).toHaveBeenLastCalledWith(7, {
      discord_channel_id: "555555555555555555",
      locale: "ru",
      broadcast_kinds: ["registration.opened", "check_in.opened"]
    });

    // The next save carries the channel the previous one saved.
    await click(container.querySelector("#broadcast-encounter\\.scheduled"));
    await saveChanges();
    expect(updateWorkspaceConfig).toHaveBeenLastCalledWith(7, {
      discord_channel_id: "555555555555555555",
      locale: "ru",
      broadcast_kinds: ["registration.opened", "check_in.opened", "encounter.scheduled"]
    });
  });

  it("names an announcement refusal instead of one flat failure", async () => {
    getById.mockResolvedValue(BOUND);
    updateWorkspaceConfig.mockRejectedValue(
      new ApiError(503, [{ msg: "discord_unavailable", code: "discord_unavailable" }])
    );
    await render();

    await click(channelPicker("Announcement Discord channel"));
    await saveChanges();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("could not be reached");
    expect(alert?.textContent).not.toContain("no longer has a linked Discord server");
    expect(notify.apiError).not.toHaveBeenCalled();
  });

  describe("channels by game", () => {
    const TWO_GAMES: Workspace = { ...BOUND, disciplines_enabled: ["lol", "overwatch"] };
    // Each card's picker name, the config its map is read from, and the save it goes out in.
    const CARDS = [
      {
        card: "mixes",
        picker: "Mix Discord channel",
        field: "mix_discord_channels",
        save: upsertWorkspaceBalancerConfig,
        store: (map: Record<string, string>) =>
          getWorkspaceBalancerConfig.mockResolvedValue({ ...CONFIG_WITH_CATEGORY, mix_discord_channels: map })
      },
      {
        card: "announcements",
        picker: "Announcement Discord channel",
        field: "discord_channels",
        save: updateWorkspaceConfig,
        store: (map: Record<string, string>) =>
          workspaceConfig.mockResolvedValue({ ...NOTIFICATION_CONFIG, discord_channels: map })
      }
    ];

    it("asks nothing about games in a workspace with one", async () => {
      getById.mockResolvedValue(BOUND);
      await render();

      expect(channelPicker("Mix Discord channel")).toBeTruthy();
      expect(container.textContent).not.toContain("Channels by game");
    });

    it.each(CARDS)("lists the enabled games in order in $card, each showing its own channel", async ({ card, picker, store }) => {
      getById.mockResolvedValue(TWO_GAMES);
      store({ overwatch: "42" });
      await render();

      const lines = [...container.querySelectorAll(`#${card} [aria-label="Channels by game"] > li`)];
      const labels = lines.map((line) => line.querySelector("label"));
      expect(labels.map((label) => label?.textContent)).toEqual(["League of Legends", "Overwatch"]);
      // The picker's own words are "Common channel" on every line: the label is what tells them apart.
      expect(labels.map((label) => label?.htmlFor)).toEqual(
        lines.map((line) => line.querySelector("button")?.id)
      );
      expect(channelPicker(`${picker}: League of Legends`)?.getAttribute("data-value")).toBe("");
      expect(channelPicker(`${picker}: Overwatch`)?.getAttribute("data-value")).toBe("42");
    });

    it.each(CARDS)("keeps a channel in $card in sight after its game is switched off, until it is cleared", async ({ picker, field, save, store }) => {
      getById.mockResolvedValue(BOUND);
      store({ lol: "43" });
      await render();

      expect(channelPicker(`${picker}: League of Legends`)?.getAttribute("data-value")).toBe("43");
      await click(channelPicker(`${picker}: League of Legends · Common channel`));
      await saveChanges();

      expect(save.mock.calls[0][1][field]).toEqual({});
    });

    it.each(CARDS)("saves the whole map of $card, a switched-off game's channel included", async ({ picker, field, save, store }) => {
      getById.mockResolvedValue(TWO_GAMES);
      store({ overwatch: "42", deadlock: "43" });
      await render();

      await click(channelPicker(`${picker}: League of Legends`));
      await saveChanges();

      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][1]).toMatchObject({
        [field]: { overwatch: "42", deadlock: "43", lol: "555555555555555555" }
      });
    });

    it.each(CARDS)("leaves the map of $card out of a save that did not touch it, for the server to keep", async ({ picker, field, save, store }) => {
      getById.mockResolvedValue(TWO_GAMES);
      store({ overwatch: "42" });
      await render();

      await click(channelPicker(picker));
      await saveChanges();

      expect(save.mock.calls[0][1][field]).toBeUndefined();
    });

    it.each(CARDS)("drops the key of a game sent back to the common channel in $card", async ({ picker, field, save, store }) => {
      getById.mockResolvedValue(TWO_GAMES);
      store({ overwatch: "42", lol: "43" });
      await render();

      await click(channelPicker(`${picker}: League of Legends · Common channel`));
      await saveChanges();

      expect(save.mock.calls[0][1][field]).toEqual({ overwatch: "42" });
    });

    it.each(CARDS)("has nothing to save in $card until a channel really differs", async ({ picker, store }) => {
      getById.mockResolvedValue(TWO_GAMES);
      store({ overwatch: "42" });
      await render();
      expect(buttonIn(container, "Save changes")).toBeUndefined();

      await click(channelPicker(`${picker}: League of Legends`));
      expect(buttonIn(container, "Save changes")).toBeTruthy();

      // A new map with the stored channels is not a change.
      await click(channelPicker(`${picker}: League of Legends · Common channel`));
      expect(buttonIn(container, "Save changes")).toBeUndefined();
    });
  });
});
