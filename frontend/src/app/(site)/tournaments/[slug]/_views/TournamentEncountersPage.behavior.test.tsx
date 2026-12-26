// @vitest-environment happy-dom
//
// This section replaced a flat, paginated 90-row table. Four things are pinned
// here, all of them the reasons the table was wrong:
//
//  1. matches are grouped, and the round view reads FINAL FIRST — ordered by
//     the bracket's own match numbering, so a Grand Final at round 2 outranks
//     the round-1 pair that fed it (§7 ⑥);
//  2. the "by time" view does not exist until the organizer has scheduled
//     something. Every tournament in the database predates match scheduling,
//     and a segment that switches to an empty view is a dead control (§7 ①);
//  3. once a schedule exists, the time view groups by calendar day, naming the
//     day's stage when its matches share one (§7 ④);
//  4. `?team=` and `?stage=` narrow the list — `?team=` is where "team matches"
//     from the teams section lands (§7 ②).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Encounter, EncounterTeam, Match } from "@/types/encounter.types";
import type { Team } from "@/types/team.types";
import tournamentService from "@/services/tournament.service";
import type { StageSummary, StageType, Standings, Tournament } from "@/types/tournament.types";

import TournamentEncountersPage from "./TournamentEncountersPage";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TOURNAMENT_ID = 88;
const WORKSPACE_ID = 3;

const getAll = vi.fn();

vi.mock("@/services/encounter.service", () => ({
  default: { getAll: (...args: unknown[]) => getAll(...args) }
}));

let search = new URLSearchParams();
const replace = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => `/tournaments/${TOURNAMENT_ID}/matches`,
  useSearchParams: () => search,
  useRouter: () => ({ replace, push: vi.fn() })
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean | null;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));

vi.mock("@/hooks/useTournamentClientData", () => ({
  useTournamentQuery: () => ({ data: tournament, isError: false, refetch: () => {} })
}));

const getFfaStage = vi.fn();
vi.mock("@/services/ffa.service", () => ({
  default: { getStage: (...args: unknown[]) => getFfaStage(...args) }
}));

/**
 * Every field spelled out rather than cast into place: `tsconfig.json` excludes
 * test files, so a fixture that lies about its shape type-checks green and
 * feeds the component a hole.
 */
function stage(id: number, name: string, order: number, stageType: StageType): StageSummary {
  return {
    id,
    tournament_id: TOURNAMENT_ID,
    name,
    description: null,
    stage_type: stageType,
    max_rounds: 5,
    order,
    node_id: 1,
    status: "completed",
    is_published: true,
    ranking_preset: null,
    tiebreak_order: null,
    scoring: {
      win: null,
      draw: null,
      loss: null,
      preset: null,
      columns: null,
      placement_points: null,
      formula: null
    },
    swiss_bye_points: null,
    swiss_qualify_wins: null,
    swiss_eliminate_losses: null,
    de_grand_final_type: "no_reset",
    seed_ranking: "slot",
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    has_custom_bracket: false,
    challonge_id: null,
    challonge_slug: null
  };
}

/**
 * Groups before playoffs by `order`, and the reverse of that by id, so a view
 * that sorted on the id would put the sections the wrong way round.
 */
const GROUPS = stage(189, "Groups", 0, "round_robin");
const PLAYOFFS = stage(188, "Playoffs", 1, "double_elimination");

const TOURNAMENT: Tournament = {
  id: TOURNAMENT_ID,
  created_at: new Date(0),
  updated_at: null,
  workspace_id: WORKSPACE_ID,
  name: "Anak Cup",
  slug: "anak-cup",
  start_date: new Date(0),
  end_date: new Date(0),
  description: null,
  challonge_id: null,
  challonge_slug: null,
  is_finished: true,
  is_hidden: false,
  status: "completed",
  auto_transitions_enabled: true,
  stages: [GROUPS, PLAYOFFS],
  participants_count: 20,
  registrations_count: 20,
  teams_count: 4,
  division_grid_version_id: null,
  division_grid_version: null,
  discipline: "overwatch",
  roster_shape: null,
  roster_locked_by_draft: null
};

/** The tournament the page reads; a test may swap it for a differently staged one. */
let tournament: Tournament = TOURNAMENT;

function team(id: number, name: string): Team {
  return {
    id,
    created_at: new Date(0),
    updated_at: null,
    name,
    image_url: null,
    avg_sr: 3000,
    total_sr: 15000,
    captain_id: id * 10,
    tournament_id: TOURNAMENT_ID,
    players: [],
    tournament: null,
    placement: null,
    group: null
  };
}

const ALPHA = team(11, "Alpha");
const BRAVO = team(12, "Bravo");
const CHARLIE = team(13, "Charlie");
const DELTA = team(14, "Delta");

function mapRow(id: number, encounterId: number, home: Team, away: Team): Match {
  return {
    id,
    created_at: "1970-01-01T00:00:00Z",
    updated_at: null,
    played_at: null,
    workspace_id: 1,
    discipline: "overwatch",
    encounter_game_id: null,
    participants: [seat(1, home, 0), seat(2, away, 0)].map((participation, index) => ({
      encounter_team_id: participation.id,
      slot: participation.slot,
      source_position: index,
      tournament_team_id: participation.team_id,
      name: participation.name,
      result: null,
      team_facts: { score: index === 0 ? 2 : 1 }
    })),
    duration_s: 680,
    encounter_id: encounterId,
    map_id: 52,
    map_index: 1,
    log_name: "log.txt",
    raw_status: null,
    raw_available: false,
    map: null,
    encounter: null
  };
}

/** The live seat a team holds in an encounter; `score` is its standing there. */
function seat(slot: number, team: Team, score: number): EncounterTeam {
  return {
    id: team.id * 10 + slot,
    slot,
    team_id: team.id,
    name: team.name,
    seed: null,
    score,
    placement: null,
    active: true,
    team
  };
}

/**
 * One settled encounter. `at` is midday UTC on purpose: a fixture timed near
 * midnight would fall on a different calendar day depending on the machine's
 * time zone, and the day grouping is local by design.
 */
function encounter(
  id: number,
  stageSummary: StageSummary,
  round: number,
  one: Team,
  two: Team,
  at: string,
  options: { group?: string; scheduled?: boolean } = {}
): Encounter {
  const ended = new Date(at);
  return {
    id,
    created_at: new Date(0),
    updated_at: null,
    name: `${one.name} vs ${two.name}`,
    slot_count: 2,
    round,
    best_of: 2,
    tournament_id: TOURNAMENT_ID,
    stage_id: stageSummary.id,
    stage_item_id: options.group ? stageSummary.id * 100 : null,
    challonge_id: null,
    status: "completed",
    closeness: 6,
    has_logs: true,
    result_status: "confirmed",
    result_source: "series_claim",
    result_version: 1,
    scheduled_at: options.scheduled === true ? ended : null,
    started_at: ended,
    ended_at: ended,
    played_at: null,
    is_live: false,
    is_final: false,
    current_map_index: null,
    confirmed_at: ended,
    sources: [],
    matches: [mapRow(id * 10, id, one, two)],
    games: [],
    teams: [seat(1, one, 2), seat(2, two, 0)],
    tournament: TOURNAMENT,
    stage: { ...stageSummary, items: [] },
    stage_item: options.group
      ? {
          id: stageSummary.id * 100,
          stage_id: stageSummary.id,
          name: options.group,
          type: "group",
          order: 0,
          inputs: []
        }
      : null
  };
}

/**
 * Five settled matches across two stages. The playoff stage carries a two-match
 * round 1 and a single-match round 2, which is what makes round 2 the Grand
 * Final by the bracket's own rule (`getDoubleEliminationFinalRounds`).
 *
 * Alpha never meets Delta, so `?team=11` has an observable consequence: Delta
 * disappears from the page entirely.
 */
function fixtures(scheduled: boolean): Encounter[] {
  const options = (group?: string) => ({ group, scheduled });
  return [
    encounter(501, GROUPS, 5, ALPHA, BRAVO, "2025-08-15T12:00:00Z", options("B")),
    encounter(502, GROUPS, 4, CHARLIE, DELTA, "2025-08-14T12:00:00Z", options("A")),
    encounter(503, PLAYOFFS, 1, ALPHA, CHARLIE, "2025-08-16T10:00:00Z", options()),
    encounter(504, PLAYOFFS, 1, BRAVO, DELTA, "2025-08-16T12:00:00Z", options()),
    encounter(505, PLAYOFFS, 2, ALPHA, CHARLIE, "2025-08-16T14:00:00Z", options())
  ];
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  tournament = TOURNAMENT;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Let queued promise callbacks and React Query's own scheduling drain. */
async function settle(ticks = 3) {
  for (let index = 0; index < ticks; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function render(encounters: Encounter[], query = "") {
  getAll.mockResolvedValue({
    results: encounters,
    total: encounters.length,
    page: 1,
    per_page: -1,
    total_pages: 1
  });
  search = new URLSearchParams(query);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en}>
          <TournamentEncountersPage tournament={tournament} slug={String(TOURNAMENT_ID)} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
  return container.textContent ?? "";
}

/** Every heading, in DOM order — the stage (`h2`) over its round cards (`h3`),
 *  and the time view's own day cards. The page's whole structure in one array. */
function headings(): string[] {
  return Array.from(container.querySelectorAll("h2, h3")).map((heading) =>
    (heading.textContent ?? "").trim()
  );
}

/** What each round or day card says beside its title ("Bo2 · 2 matches"). */
function cardMeta(): string[] {
  return Array.from(container.querySelectorAll("article header")).map((header) => {
    const title = header.querySelector("h3")?.textContent ?? "";
    return (header.textContent ?? "").replace(title, "").trim();
  });
}

/** The view switcher, or `null` when the section offers a single view. */
function segment(): { labels: string[]; selected: string | null } | null {
  const tablist = container.querySelector('[role="radiogroup"]');
  if (!tablist) return null;
  const tabs = Array.from(tablist.querySelectorAll('[role="radio"]'));
  return {
    labels: tabs.map((tab) => (tab.textContent ?? "").trim()),
    selected:
      tabs.find((tab) => tab.getAttribute("aria-checked") === "true")?.textContent?.trim() ?? null
  };
}

/** The leading cell of every match row, in DOM order: the first cell of the series line. */
function leadingCells(): string[] {
  return Array.from(container.querySelectorAll("details > summary > div > span:first-child")).map(
    (cell) => (cell.textContent ?? "").trim()
  );
}

const COPY = en.tournamentDetail.matches;

describe("tournament matches", () => {
  it("groups by stage and round, final first, without a time view to switch to", async () => {
    // A lower-bracket match on top of the fixtures, so the bracket's three sides all show.
    await render([
      ...fixtures(false),
      encounter(506, PLAYOFFS, -1, CHARLIE, DELTA, "2025-08-16T13:00:00Z")
    ]);

    // Playoffs first (later stage): its Grand Final, then the upper bracket, then
    // the lower; then the group rounds counting down. The stage is said once, over
    // its rounds, instead of in front of every one of them.
    expect(headings()).toEqual([
      "Playoffs",
      "Grand Final",
      "UB Final",
      "LB Final",
      "Groups",
      "Round 5",
      "Round 4"
    ]);
    // The round's shared format is said once, on its card, with the count.
    expect(cardMeta()).toEqual(["Bo2", "Bo2 · 2 matches", "Bo2", "Bo2", "Bo2"]);
    // No `scheduled_at` anywhere: one view, so no switcher at all.
    expect(segment()).toBeNull();
    // Elimination rows lead with the bracket's match number; a group round says
    // its group on the card, so its rows lead with nothing.
    expect(leadingCells()).toEqual(["M4", "M1", "M2", "M3", "", ""]);
  });

  it("offers the time view once anything is scheduled, and groups it by day", async () => {
    await render(fixtures(true));

    expect(segment()).toEqual({
      labels: [COPY.viewRound, COPY.viewTime],
      selected: COPY.viewRound
    });

    const text = await render(fixtures(true), "view=time");
    const days = headings();
    expect(days).toHaveLength(3);
    // Newest day first; the stage names the day because that day's matches all
    // belong to one, and the count is the day's own.
    expect(days[0]).toContain("Aug 16");
    expect(days[0]).toContain("Playoffs");
    expect(cardMeta()[0]).toBe("3 matches");
    expect(days[1]).toContain("Aug 15");
    expect(days[1]).toContain("Groups");
    expect(days[2]).toContain("Aug 14");
    // The round moves into the row, since the day heading no longer names it.
    expect(text).toContain("Grand Final · Bo2");
    expect(text).toContain("Group B · Bo2");
  });

  it("puts a live match in its own section as a card", async () => {
    const live: Encounter = {
      ...encounter(506, PLAYOFFS, 3, ALPHA, BRAVO, "2025-09-01T11:00:00Z", { scheduled: true }),
      status: "in_progress",
      teams: [seat(1, ALPHA, 1), seat(2, BRAVO, 1)],
      ended_at: null,
      is_live: true,
      confirmed_at: null
    };
    await render([...fixtures(true), live], "view=time");

    expect(headings()[0]).toBe(COPY.now);
    // The card, not a row: `MatchCard` marks itself live.
    expect(container.querySelector("[data-live]")).not.toBeNull();
  });

  it("narrows the list to one team, and to one stage", async () => {
    const byTeam = await render(fixtures(false), "team=11");

    expect(headings()).toEqual(["Playoffs", "Grand Final", "UB Final", "Groups", "Round 5"]);
    expect(byTeam).toContain("Alpha");
    // Alpha never played Delta, so the only opponent left out is observable.
    expect(byTeam).not.toContain("Delta");

    const byStage = await render(fixtures(false), `stage=${GROUPS.id}`);
    expect(headings()).toEqual(["Groups", "Round 5", "Round 4"]);
    // The playoff rows are gone with their stage: no bracket match number left.
    expect(byStage).not.toContain("M3");
  });

  it("says nothing exists rather than showing an empty grouping", async () => {
    const text = await render([]);

    expect(text).toContain(en.tournamentDetail.publicPages.matches.emptyTitle);
    // The state card's own title is the only heading: no stage or round grouping.
    expect(headings()).toEqual([en.tournamentDetail.publicPages.matches.emptyTitle]);
    expect(segment()).toBeNull();
  });

  it("offers a way out when the filters exclude everything", async () => {
    const text = await render(fixtures(false), "team=999");

    expect(text).toContain(en.tournamentDetail.pageState.filteredEmpty.title);
    expect(headings()).toEqual([en.tournamentDetail.pageState.filteredEmpty.title]);
  });
});

describe("a Swiss round's bye", () => {
  const SWISS = stage(400, "Swiss", 0, "swiss");
  const rounds = [
    encounter(601, SWISS, 1, ALPHA, BRAVO, "2025-08-14T12:00:00Z"),
    encounter(602, SWISS, 2, ALPHA, CHARLIE, "2025-08-15T12:00:00Z")
  ];
  const standing = (team: Team, byeRounds: number[]) =>
    ({ stage_id: SWISS.id, team_id: team.id, team, bye_rounds: byeRounds }) as Standings;
  const getStandings = vi.spyOn(tournamentService, "getStandings");

  beforeEach(() => {
    tournament = { ...TOURNAMENT, stages: [SWISS] };
    getStandings.mockResolvedValue([standing(ALPHA, []), standing(CHARLIE, [1]), standing(BRAVO, [2])]);
  });

  it("closes the card of its own round", async () => {
    await render(rounds);

    const cards = Array.from(container.querySelectorAll("article"), (card) => [
      card.querySelector("h3")?.textContent,
      ...Array.from(card.querySelectorAll("[data-bye]"), (line) => line.textContent)
    ]);
    expect(cards).toEqual([
      ["Round 2", "Bravo has a bye this round"],
      ["Round 1", "Charlie has a bye this round"]
    ]);
  });

  it("stays out of a list narrowed to one team", async () => {
    await render(rounds, "team=11");
    expect(container.querySelector("[data-bye]")).toBeNull();
  });

  it("does not read the standings of a tournament without a Swiss stage", async () => {
    tournament = TOURNAMENT;
    await render(fixtures(false));
    expect(getStandings).not.toHaveBeenCalled();
    expect(container.querySelector("[data-bye]")).toBeNull();
  });
});

describe("FFA lobbies", () => {
  const LEAGUE = stage(300, "League", 0, "ffa_league");
  const row = (
    teamId: number,
    name: string,
    position: number | null,
    points: number,
    played: number
  ) => ({
    team_id: teamId,
    team_name: name,
    team_image_url: null,
    slot: teamId,
    position,
    tie_group: null,
    is_pinned: false,
    points,
    games_played: played,
    wins: 0,
    stats: {},
    games: [
      {
        position: 1,
        state: played > 0 ? ("confirmed" as const) : null,
        placement: null,
        points: null,
        stats: null
      },
      { position: 2, state: null, placement: null, points: null, stats: null }
    ]
  });
  const lobby = (id: number, name: string, status: string, rows: ReturnType<typeof row>[]) => ({
    encounter_id: id,
    tournament_id: TOURNAMENT_ID,
    stage_id: LEAGUE.id,
    stage_item_id: null,
    name,
    status,
    result_status: "none" as const,
    best_of: 2,
    scheduled_at: null,
    rules: { columns: [], placement_points: [], formula: "place_pts", requires_placement: true },
    rows
  });

  beforeEach(() => {
    tournament = { ...TOURNAMENT, status: "live", stages: [LEAGUE] };
    getFfaStage.mockResolvedValue([
      lobby(6687, "Lobby A", "open", [row(1, "QA-Alpha", 2, 7, 1), row(2, "QA-Bravo", 1, 18, 1)]),
      lobby(6688, "Lobby B", "open", [row(3, "QA-Charlie", null, 0, 0)])
    ]);
  });
  afterEach(() => {
    tournament = TOURNAMENT;
  });

  it("lists an FFA-only tournament's lobbies instead of saying nothing exists", async () => {
    const text = await render([]);

    expect(getFfaStage).toHaveBeenCalledWith(TOURNAMENT_ID, LEAGUE.id);
    expect(text).not.toContain(en.tournamentDetail.publicPages.matches.emptyTitle);
    expect(headings()).toEqual(["League · Lobbies"]);
    expect(text).toContain("Lobby A");
    expect(text).toContain("Leader: QA-Bravo");
    // No game played in B, so no leader to name.
    expect(text).toContain("Lobby B");
    expect(text).not.toContain("Leader: QA-Charlie");
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/encounters/6687");
  });

  it("keeps only the lobby a filtered team sits in", async () => {
    const text = await render([], "team=3");

    expect(text).toContain("Lobby B");
    expect(text).not.toContain("Lobby A");
  });
});
