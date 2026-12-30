// The HTML the server sends, the layout's seed and the overview's own put together the way the route nests them. A read
// the shell creates empty before the tab's seed arrives would leave the tab a skeleton here, and here only.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { canonicalDisplay } from "@/lib/player";
import disciplineService from "@/services/discipline.service";
import catalogService from "@/services/catalog.service";
import encounterService from "@/services/encounter.service";
import pickBanService from "@/services/pickBan.service";
import registrationService from "@/services/registration.service";
import statisticsService from "@/services/statistics.service";
import streamService from "@/services/stream.service";
import teamService from "@/services/team.service";
import tournamentService from "@/services/tournament.service";
import workspaceService from "@/services/workspace.service";
import type { Encounter, EncounterTeam } from "@/types/encounter.types";
import type { StreamEntry } from "@/types/stream.types";
import type { Team } from "@/types/team.types";
import type { StageSummary, Standings, Tournament } from "@/types/tournament.types";
import type { WorkspaceListItem } from "@/types/workspace.types";

import TournamentOverviewBoundary from "./TournamentOverviewBoundary";
import TournamentClientLayout from "./_components/TournamentClientLayout";
import TournamentTabBoundary from "./_prefetch";
import { prefetchOverview } from "./_queries/overview";
import TournamentOverviewPage from "./_views/TournamentOverviewPage";

const SLUG = "anak-cup";

vi.mock("next/navigation", () => ({
  usePathname: () => "/tournaments/anak-cup",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} })
}));

const tournament: Tournament = {
  id: 88,
  created_at: new Date(0),
  updated_at: null,
  workspace_id: 3,
  name: "Anak Cup",
  slug: SLUG,
  start_date: new Date("2024-08-12T10:00:00Z"),
  end_date: new Date("2024-08-13T22:00:00Z"),
  description: null,
  challonge_id: null,
  challonge_slug: null,
  is_finished: true,
  is_hidden: false,
  flow_nodes: [],
  status: "completed",
  auto_transitions_enabled: true,
  stages: [
    {
      id: 7,
      tournament_id: 88,
      name: "Playoff",
      description: null,
      stage_type: "single_elimination",
      max_rounds: 1,
      order: 1,
      node_id: 1,
      status: "completed",
      is_published: true,
      best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null }
    } as unknown as StageSummary
  ],
  participants_count: 20,
  registrations_count: 24,
  teams_count: 4,
  division_grid_version_id: null,
  division_grid_version: null,
  discipline: "overwatch",
  roster_shape: null,
  roster_locked_by_draft: null,
  links: [],
  cover_image_url: null,
  logo_url: null
} as Tournament;

const team = (id: number, name: string, players: string[] = []): Team =>
  ({
    id,
    name,
    image_url: null,
    avg_sr: 3500,
    tournament_id: 88,
    placement: null,
    group: null,
    players: players.map((playerName, index) => ({
      id: id * 100 + index,
      name: playerName,
      display: canonicalDisplay(playerName),
      rank: 3500,
      role: { dimension: "player_role", role: "damage" },
      user_id: id * 1000 + index,
      team_id: id,
      is_substitution: false
    }))
  }) as unknown as Team;

const TEAMS = [
  team(1, "Alpha", ["yaLucky"]),
  team(2, "Beta"),
  team(3, "Gamma"),
  team(4, "Delta")
];

function match(
  id: number,
  [one, two]: [Team, Team],
  [first, second]: [number, number],
  overrides: Partial<Encounter> = {}
): Encounter {
  const seat = (slot: number, entry: Team, score: number) =>
    ({ id: entry.id * 10, slot, team_id: entry.id, name: entry.name, score, team: entry }) as EncounterTeam;
  return {
    id,
    name: `M${id}`,
    round: 1,
    best_of: 3,
    tournament_id: 88,
    stage_id: 7,
    status: "completed",
    result_status: "confirmed",
    ended_at: "2024-08-12T13:00:00.000Z",
    games: [],
    matches: [],
    teams: [seat(1, one, first), seat(2, two, second)],
    ...overrides
  } as unknown as Encounter;
}

const page = <T,>(results: T[]) => ({ results, total: results.length, page: 1, per_page: -1 });

beforeEach(() => {
  vi.spyOn(tournamentService, "getPublicOverview").mockResolvedValue(tournament);
  vi.spyOn(tournamentService, "getStandings").mockResolvedValue([]);
  vi.spyOn(tournamentService, "getPlayerStats").mockResolvedValue({ players: [], total_players: 0 });
  vi.spyOn(tournamentService, "getPickBanOutcomes").mockResolvedValue({ hero_bans: [], map_outcomes: [] });
  vi.spyOn(tournamentService, "getMoments").mockResolvedValue({ moments: [] });
  vi.spyOn(encounterService, "getAll").mockResolvedValue(page([match(3, [TEAMS[0], TEAMS[1]], [3, 2])]));
  vi.spyOn(teamService, "getAll").mockResolvedValue(page(TEAMS));
  vi.spyOn(statisticsService, "getCharacterPlaytime").mockResolvedValue(page([]));
  vi.spyOn(catalogService, "list").mockResolvedValue(page([]));
  vi.spyOn(disciplineService, "metadata").mockRejectedValue(new Error("not in this test"));
  vi.spyOn(pickBanService, "listPublicConfigs").mockResolvedValue({ configs: [] });
  vi.spyOn(registrationService, "getForm").mockResolvedValue(null);
  vi.spyOn(streamService, "getTournamentVods").mockResolvedValue({ vods: [] });
  vi.spyOn(workspaceService, "getAll").mockResolvedValue([
    { id: 3, name: "Anak Community", slug: "anak", icon_url: null, is_hidden: false } as WorkspaceListItem
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function serverHtml(): Promise<string> {
  const tab: ReactNode = await TournamentTabBoundary({
    slug: SLUG,
    prefetch: prefetchOverview,
    children: (overview) => <TournamentOverviewPage tournamentId={overview.id} slug={SLUG} />
  });
  const shell: ReactNode = await TournamentOverviewBoundary({
    slug: SLUG,
    children: <TournamentClientLayout slug={SLUG}>{tab}</TournamentClientLayout>
  });
  return renderToString(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        {shell}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

const headerOf = (html: string) => html.slice(html.indexOf("<header"), html.indexOf("</header>"));

describe("an open tournament's server render", () => {
  it("says in the header how long is left to the next phase", async () => {
    vi.spyOn(registrationService, "listRegistrations").mockRejectedValue(new Error("not in this test"));
    vi.spyOn(tournamentService, "getPublicOverview").mockResolvedValue({
      ...tournament,
      status: "live",
      stages: [],
      flow_nodes: [
        {
          id: 21,
          kind: "registration",
          name: "Registration",
          status: "open",
          config: {},
          schedule: [
            {
              phase: "check_in",
              starts_at: new Date(Date.now() + 5 * 3_600_000 + 60_000).toISOString(),
              ends_at: null
            }
          ],
          stage_id: null
        } as unknown as NonNullable<Tournament["flow_nodes"]>[number]
      ]
    });

    expect(headerOf(await serverHtml())).toContain("in 5 hours");
  });
});

describe("a live tournament's server render", () => {
  it("leads to the participants on air when the organizer set no broadcast", async () => {
    vi.spyOn(tournamentService, "getPublicOverview").mockResolvedValue({
      ...tournament,
      status: "live",
      flow_nodes: undefined,
      stages: tournament.stages.map((stage) => ({ ...stage, status: "live" }))
    });
    vi.spyOn(streamService, "getTournamentStreams").mockResolvedValue({
      official: [],
      participants: [
        { platform: "twitch", channel: "yalucky", url: "https://twitch.tv/yalucky", live: true } as StreamEntry
      ],
      cast: null
    });

    const html = await serverHtml();
    expect(headerOf(html)).toMatch(/href="\/tournaments\/anak-cup\/stream"[^>]*>(?:<svg.*?<\/svg>)?Watch, 1 live</);
    expect(html).toContain('aria-label="Streams, 1 live"');
  });
});

describe("a finished tournament's server render", () => {
  // The page can be kept by a browser or a proxy; the read behind it is withheld while predictions are open.
  it.each(["live", "completed"] as const)("never reads the title odds of a %s one", async (status) => {
    vi.spyOn(tournamentService, "getPublicOverview").mockResolvedValue({ ...tournament, status });
    const getOdds = vi.spyOn(tournamentService, "getOdds");

    await serverHtml();
    expect(getOdds).not.toHaveBeenCalled();
  });

  it("names the community in the header", async () => {
    expect(headerOf(await serverHtml())).toContain('href="/workspace/anak"');
  });

  it("still renders the page when the directory of communities fails", async () => {
    vi.spyOn(workspaceService, "getAll").mockRejectedValue(new Error("upstream unavailable"));

    const header = headerOf(await serverHtml());
    expect(header).toContain("Anak Cup");
    expect(header).not.toContain("/workspace/");
  });

  it("shows the champion and their roster", async () => {
    const html = await serverHtml();
    const podium = html.slice(html.indexOf(`aria-label="${en.tournamentDetail.podium.label}"`));

    expect(html).toContain(`aria-label="${en.tournamentDetail.podium.label}"`);
    expect(podium).toContain("Alpha");
    expect(podium).toContain("yaLucky");
  });

  it("reads the standings for third place once the matches hold a bronze one", async () => {
    vi.spyOn(encounterService, "getAll").mockResolvedValue(
      page([
        match(3, [TEAMS[0], TEAMS[1]], [3, 2]),
        match(5, [TEAMS[2], TEAMS[3]], [0, 2], { is_third_place: true })
      ])
    );
    const getStandings = vi
      .spyOn(tournamentService, "getStandings")
      .mockResolvedValue([
        { id: 1, team_id: 4, stage_id: 7, position: 3, overall_position: 3, team: TEAMS[3] } as Standings
      ]);

    const html = await serverHtml();

    expect(getStandings).toHaveBeenCalledTimes(1);
    expect(html.slice(html.indexOf(`aria-label="${en.tournamentDetail.podium.label}"`))).toContain("Delta");
  });
});
