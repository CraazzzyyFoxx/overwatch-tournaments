// @vitest-environment happy-dom
//
// The lobby list a profile's rank tile opens: who each player was in that tournament beside their number, and a dash
// for what is unknown. The divisions are on the tournament's grid, never the viewer's workspace one.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { canonicalDisplay } from "@/lib/player";
import { catalogEntity } from "@/test/catalog";
import type { LobbyLeaderboard, UserTournamentWithStats } from "@/types/user.types";

import LobbyLeaderboardModal from "./LobbyLeaderboardModal";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getTournamentLeaderboard = vi.fn();
vi.mock("@/services/user.service", () => ({
  default: { getTournamentLeaderboard: (...args: unknown[]) => getTournamentLeaderboard(...args) }
}));
vi.mock("@/services/catalog.service", () => ({
  default: {
    list: async () => ({
      results: [
        catalogEntity({ id: 9, kind: "character", name: "Ana", slug: "ana" }),
        catalogEntity({ id: 7, kind: "character", name: "Reinhardt", slug: "reinhardt" })
      ],
      total: 2,
      page: 1,
      per_page: -1
    })
  }
}));

const TOURNAMENT = {
  id: 72,
  discipline: "overwatch",
  division_grid_version: { id: 1, tiers: [{ id: 4, number: 4, name: "Division Four", icon_url: "/four.png" }] }
} as unknown as UserTournamentWithStats;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("shows each player's division, team, place and heroes, and a dash for what is unknown", async () => {
  getTournamentLeaderboard.mockResolvedValue({
    stat: "impact_rank",
    total_players: 2,
    entries: [
      {
        rank: 1,
        player_id: 1,
        display: canonicalDisplay("Kenny"),
        value: 1.5,
        team: { id: 2, name: "Beta & Co" },
        placement: 3,
        division: 4,
        character_ids: [7, 9]
      },
      {
        rank: 2,
        player_id: 2,
        display: canonicalDisplay("Walker"),
        value: 4,
        team: null,
        placement: null,
        division: null,
        character_ids: []
      }
    ]
  } satisfies LobbyLeaderboard);

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="en" messages={en}>
          <LobbyLeaderboardModal
            userId={1}
            tournament={TOURNAMENT}
            stat="impact_rank"
            statLabel="MVP"
            onClose={() => {}}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.querySelectorAll('[role="dialog"] tbody [title="Ana"]')).toHaveLength(1);
  });

  const heads = [...document.querySelectorAll('[role="dialog"] th')].map((head) => head.textContent);
  expect(heads).toEqual(["#", "Player", "MVP", "Division", "Team", "Place", "Heroes"]);
  const [known, unknown] = [...document.querySelectorAll('[role="dialog"] tbody tr')].map((row) => [
    ...row.querySelectorAll("td")
  ]);
  expect(known[3].querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Division Four");
  expect(known[4].querySelector("a")?.getAttribute("href")).toBe("/tournaments/72/teams?q=Beta%20%26%20Co");
  expect(known[5].textContent).toBe("3");
  expect([...known[6].querySelectorAll("[title]")].map((hero) => hero.getAttribute("title"))).toEqual([
    "Reinhardt",
    "Ana"
  ]);
  expect(unknown.slice(3).map((cell) => cell.textContent)).toEqual(["—", "—", "—", "—"]);
});
