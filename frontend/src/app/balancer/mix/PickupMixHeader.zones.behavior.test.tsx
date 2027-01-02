// @vitest-environment happy-dom
//
// The header and the settings sheet read their copy from the zone bundle their page mounts, and a bundle ships only
// `pickBan.mixBans` and `pickBan.rules.preset` of the pick-ban namespace (`check-zone-boundaries` Z4). So these mount
// under the real projections, not the test setup's whole-English fallback.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { pageMessages } from "@/test/zone-messages";
import type { CustomGame } from "@/services/custom-game.service";

import { PickupMixHeader } from "./PickupMixHeader";
import { PickupMixSettings } from "./PickupMixSettings";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/services/pickBan.service", () => ({
  default: {
    getRulesCatalog: async () => ({
      leaves: [],
      constraints: [],
      groups: { hero: [], map: [] },
      presets: [
        {
          id: "hero_classic",
          kind: "hero",
          modes: ["pool"],
          first_ban_rotation: null,
          ruleset: { version: 2, timer_seconds: null, on_timeout: "random_fill", phases: [] },
          mix_eligible: true,
        },
      ],
    }),
  },
}));

const GAME = {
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
  hero_ban_preset: null,
  settings: { points_per_win: 0, rating_mode: "points", team_names: {}, workspace_discord_channel_id: null },
} as unknown as CustomGame;

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

/** Renders under the bundle and returns the messages it lacked. */
async function mount(messages: Record<string, unknown>, node: ReactNode) {
  const missing: string[] = [];
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={messages} onError={(error) => missing.push(error.message)}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          {node}
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
  });
  await act(async () => {
    await tick();
  });
  return missing;
}

const noop = () => undefined;

function header(heroBanPreset: string | null) {
  return (
    <PickupMixHeader
      canWrite={false}
      game={{ ...GAME, hero_ban_preset: heroBanPreset }}
      community={null}
      onRename={async () => undefined}
      onOpenSettings={noop}
      join={null}
    />
  );
}

function settings(heroBanPreset: string) {
  return (
    <PickupMixSettings
      open
      onOpenChange={noop}
      game={{ ...GAME, hero_ban_preset: heroBanPreset }}
      showsRoles
      onSetSelfService={noop}
      savingSelfService={false}
      onPostSignup={noop}
      postingSignup={false}
      onDeleteDiscordPost={noop}
      deletingDiscordPost={false}
      onSetBanPreset={noop}
      onSetFearless={noop}
      onSetHeroClocks={noop}
      onSetHeroPickers={noop}
      savingBanPreset={false}
      onSetDraftSettings={noop}
      savingDraftSettings={false}
      onLobbyCountChange={noop}
      settingLobbyCount={false}
      voice={null}
      onOpenAccess={noop}
      onCloseMix={noop}
      closingMix={false}
      onDeleteMix={noop}
      deleting={false}
    />
  );
}

describe.each(["tools", "web"] as const)("the mix's header and settings under the %s bundle", (zone) => {
  const messages = pageMessages(en, zone);

  it("names the mix's preset to a viewer", async () => {
    expect(await mount(messages, header("hero_classic"))).toEqual([]);

    expect(document.body.textContent).toContain(en.pickBan.rules.preset.hero_classic);
  });

  it("says a mix without one plays no bans", async () => {
    expect(await mount(messages, header(null))).toEqual([]);

    expect(document.body.textContent).toContain(en.pickBan.mixBans.none);
  });

  it("gives a host the settings with every word in place, the select on the preset's name", async () => {
    expect(await mount(messages, settings("hero_classic"))).toEqual([]);

    const select = document.querySelector(`[role="combobox"][aria-label="${en.pickBan.mixBans.label}"]`);
    expect(select?.textContent?.trim()).toBe(en.pickBan.rules.preset.hero_classic);
  });
});

it("misses the copy in a bundle without the projection: the cases above are the bundle's doing", async () => {
  const { pickBan: _projected, ...withoutPickBan } = pageMessages(en, "tools");

  // A preset the copy lacks falls back to its code without an error; any other missing message reports one.
  await mount(withoutPickBan, header("hero_classic"));
  expect(document.body.textContent).not.toContain(en.pickBan.rules.preset.hero_classic);
  expect(await mount(withoutPickBan, header(null))).not.toEqual([]);
});
