// @vitest-environment happy-dom
//
// Mixes on the profile, by who the player is: with tournaments they stand on the overview; with mixes alone over the
// panel, which then speaks of tournaments only; with neither the panel is what it always was. One read a game.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { act, isValidElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type * as OverviewModule from "@/app/(site)/users/_views/UserOverviewPage";
import messages from "@/i18n/messages/en.json";
import { formatterFor } from "@/lib/datetime/formatter";
import type * as CustomGameModule from "@/services/custom-game.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { resolveServer } from "@/test/resolve-server";
import { navigation } from "@/test/url-navigation";

import UserPage from "./page";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const playerRecord = vi.hoisted(() => vi.fn());
const overviewReads = vi.hoisted(() => vi.fn(async () => null));
const shown = vi.hoisted(() => ({ tournaments: [] as unknown[] }));

vi.mock("next/navigation", async () => (await import("@/test/url-navigation")).nextNavigationMock);
vi.mock("next-intl/server", () => ({
  getTranslations: async () => createTranslator({ locale: "en", messages })
}));
vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => formatterFor("en", "UTC") }));
vi.mock("@/lib/site/tenant-host", () => ({
  resolveStatsScope: async () => "all",
  resolveServerDisciplineScope: async () => ({ stored: "all", lastGame: null, axis: "all", hostLockedWorkspaceId: null })
}));
vi.mock("@/services/discipline.service", async () => (await import("@/test/discipline-metadata")).disciplineServiceMock);
vi.mock("@/services/custom-game.service", async (importOriginal) => ({
  ...(await importOriginal<typeof CustomGameModule>()),
  customGameService: { playerRecord }
}));
vi.mock("@/services/user.service", () => ({
  default: {
    getUserByName: async () => ({ id: 108, name: "Ana#1234" }),
    getUserProfile: async () => ({
      roles: [],
      tournaments: shown.tournaments,
      games: shown.tournaments.length
        ? [{ discipline: "overwatch", roles: [], tournaments_count: 1, tournaments_won: 0 }]
        : [],
      tournaments_count: shown.tournaments.length,
      tournaments_won: 0,
      characters_count: 0,
      maps_total: 0
    }),
    getUserCareer: async () => ({ accounts: [] }),
    getUserTournament: overviewReads,
    getUserTournamentEncounters: async () => [],
    getUserTournaments: async () => ({ results: [], division_grid_versions: [] }),
    getUserCharacters: async () => null,
    getUserEncounters: async () => ({ results: [], total: 0 }),
    getUserAchievements: async () => [],
    getUserBestTeammates: async () => ({ results: [], total: 0 }),
    getSubRoles: async () => ({ users: [] }),
    getUserRivals: async () => ({ maps: 0, results: [] })
  }
}));
// The overview awaits its sections, as the RSC renderer does (`resolveServer` only awaits async components).
vi.mock("@/app/(site)/users/_views/UserOverviewPage", async (importOriginal) => {
  const actual = await importOriginal<typeof OverviewModule>();
  return { ...actual, default: async (props: Parameters<typeof actual.default>[0]) => actual.default(props) };
});
vi.mock("@/app/(site)/users/components/header/UserHeader", () => ({ default: () => null }));
vi.mock("@/app/(site)/users/components/shared/profile-jsonld", () => ({ ProfileJsonLd: () => null }));
vi.mock("@/app/(site)/users/components/overview/OverviewCareerList", () => ({ default: () => null }));
vi.mock("@/app/(site)/users/components/overview/OverviewRoleSplit", () => ({ default: () => null }));
vi.mock("@/app/(site)/users/components/overview/OverviewRecentEncounters", () => ({ default: () => null }));
vi.mock("@/app/(site)/users/components/overview/OverviewAchievementsPreview", () => ({ default: () => null }));
vi.mock("@/disciplines/registry/profile", () => ({ loadProfileUI: Object.assign(async () => null, { peek: () => undefined }) }));

const none = { games: 0, wins: 0, place: null, ranked: 41, min_games: 3, last: [] };
const played = {
  ...none,
  games: 33,
  wins: 22,
  place: 3,
  last: [{ outcome: "win", custom_game_id: 20, mix_name: "Friday night", played_at: "2026-12-26T19:00:00Z" }]
};
const NEVER = "Ana hasn't played Overwatch";
const NO_TOURNAMENTS = "Ana hasn't played in Overwatch tournaments yet";

/** Fallbacks are rendered by the server too, whatever they read included; `resolveServer` leaves them alone. */
async function resolveFallbacks(node: ReactNode): Promise<void> {
  if (Array.isArray(node)) return void (await Promise.all(node.map(resolveFallbacks)));
  if (!isValidElement(node)) return;
  const { fallback, children } = (node as ReactElement<{ fallback?: ReactNode; children?: ReactNode }>).props;
  await Promise.all([resolveServer(fallback).then(resolveFallbacks), resolveFallbacks(children)]);
}

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  shown.tournaments = [];
  playerRecord.mockReset();
  overviewReads.mockClear();
  useWorkspaceStore.setState({ currentWorkspaceId: null, statsScope: "all", hostLockedWorkspaceId: null, gameScope: "all", lastGame: null });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(url: string) {
  navigation.reset(url);
  const search = Object.fromEntries(new URL(url, "http://x").searchParams);
  const page = await resolveServer(
    await UserPage({ params: Promise.resolve({ slug: "Ana-1234" }), searchParams: Promise.resolve(search) })
  );
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          {page}
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
}
const mixLinks = () => container.querySelectorAll('a[href="/balancer/mix/20"]');

it("puts the mixes of a player with tournaments on the overview", async () => {
  shown.tournaments = [{ id: 1, name: "Overwatch Open", discipline: "overwatch" }];
  playerRecord.mockResolvedValue(played);
  await render("/users/Ana-1234?discipline=overwatch");

  expect(container.querySelectorAll('[role="tab"]').length).toBeGreaterThan(1);
  expect(mixLinks()).toHaveLength(1);
  expect(container.textContent).not.toContain("hasn't played");
  expect(playerRecord.mock.calls).toEqual([[108, "overwatch", "all"]]);
});

it("shows a player of mixes alone their mixes, and says only that they have no tournaments", async () => {
  playerRecord.mockResolvedValue(played);
  await render("/users/Ana-1234?discipline=overwatch");

  expect(mixLinks()).toHaveLength(1);
  expect(container.textContent).toContain(NO_TOURNAMENTS);
  expect(container.textContent).not.toContain(NEVER);
  expect(playerRecord.mock.calls).toEqual([[108, "overwatch", "all"]]);
});

it("starts none of the overview's reads for them while their mixes are on the way", async () => {
  playerRecord.mockResolvedValue(played);
  const visit = async () => {
    const search = Promise.resolve({ discipline: "overwatch" });
    await resolveFallbacks(
      await resolveServer(await UserPage({ params: Promise.resolve({ slug: "Ana-1234" }), searchParams: search }))
    );
  };
  await visit();
  expect(playerRecord).toHaveBeenCalledTimes(1);
  expect(overviewReads).not.toHaveBeenCalled();

  // Whoever has tournaments gets the overview from there, without waiting for the ladder.
  shown.tournaments = [{ id: 1, name: "Overwatch Open", discipline: "overwatch" }];
  await visit();
  expect(overviewReads).toHaveBeenCalled();
});

it("speaks only of tournaments when their mixes cannot be read", async () => {
  playerRecord.mockRejectedValue(new Error("down"));
  await render("/users/Ana-1234?discipline=overwatch");

  expect(container.textContent).toContain(NO_TOURNAMENTS);
  expect(container.textContent).not.toContain(NEVER);
  expect(mixLinks()).toHaveLength(0);
});

it("finds them under all games too, naming the game they were played in", async () => {
  playerRecord.mockImplementation(async (_: number, discipline: string) => (discipline === "overwatch" ? played : none));
  await render("/users/Ana-1234");

  expect(mixLinks()).toHaveLength(1);
  expect(container.querySelector('[data-slot="card"]')?.textContent).toContain("Overwatch");
  expect(container.textContent).toContain(messages.users.profile.empty.title);
});

it("leaves the panel as it was for a player with neither", async () => {
  playerRecord.mockResolvedValue(none);
  await render("/users/Ana-1234?discipline=overwatch");

  expect(container.textContent).toContain(NEVER);
  expect(container.querySelector('a[href^="/balancer/mix"]')).toBeNull();
});
