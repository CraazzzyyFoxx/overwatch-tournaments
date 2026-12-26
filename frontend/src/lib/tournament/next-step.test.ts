import { describe, expect, it } from "vitest";

import type { Encounter } from "@/types/encounter.types";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { StageSummary, Standings } from "@/types/tournament.types";

import { needsSwissVerdict, nextStep, type NextStep } from "./next-step";

const START = Date.parse("2026-12-26T12:00:00Z");
const END = Date.parse("2026-12-26T13:00:00Z");
const DURING = START + 60_000;
const WINDOW = {
  phase: "check_in",
  starts_at: new Date(START).toISOString(),
  ends_at: new Date(END).toISOString()
};

const registration = (
  status: string,
  { config = { check_in: true }, schedule = [WINDOW] }: { config?: object; schedule?: object[] } = {}
) =>
  ({ id: 21, kind: "registration", name: "Sign-up", status, config, schedule }) as unknown as TournamentFlowNode;
const formation = (status: string) =>
  ({
    id: 22,
    kind: "formation",
    name: "Teams",
    status,
    config: { mode: "balancer" },
    schedule: [],
    pool_registration_node_ids: [21]
  }) as unknown as TournamentFlowNode;
// The fixtures leave empty fields out, as the server does: a `null` here would hide a check that only knows `null`.
const stage = (overrides: Partial<StageSummary> = {}) =>
  ({
    id: 7,
    order: 0,
    stage_type: "swiss",
    status: "live",
    is_published: true,
    max_rounds: 5,
    ...overrides
  }) as StageSummary;

const ME = { id: 1, name: "Alpha" };
/** A series of my team (seat 1) against `opponent`; a null one is a seat nobody has taken yet. */
const series = (
  id: number,
  round: number,
  overrides: Partial<Encounter> & { opponent?: string | null; score?: [number, number] } = {}
) => {
  const { opponent = "Beta", score = [0, 0], ...rest } = overrides;
  return {
    id,
    round,
    stage_id: 7,
    status: "open",
    is_live: false,
    teams: [
      { id: id * 10, slot: 1, team_id: 1, name: "Alpha", score: score[0] },
      opponent === null
        ? { id: id * 10 + 1, slot: 2, name: "TBD", score: 0 }
        : { id: id * 10 + 1, slot: 2, team_id: 2, name: opponent, score: score[1] }
    ],
    ...rest
  } as unknown as Encounter;
};

type Input = Parameters<typeof nextStep>[0];

/** A tournament in check-in with an approved entry that has not checked in; every case states only what differs. */
function step({
  status = "live",
  node = registration("check_in"),
  teams = formation("draft"),
  stages = [stage({ status: "draft" })],
  entry = {},
  now = DURING,
  ...rest
}: {
  status?: Input["tournament"]["status"];
  node?: TournamentFlowNode;
  teams?: TournamentFlowNode | null;
  stages?: StageSummary[];
  entry?: { status?: string; checked_in?: boolean } | null;
  now?: number;
  team?: Input["team"];
  series?: Encounter[];
  standings?: Input["standings"];
} = {}): NextStep | null {
  return nextStep(
    {
      tournament: { status, stages, flow_nodes: teams ? [node, teams] : [node] },
      node,
      registration: entry && { status: "approved", checked_in: false, ...entry },
      team: "team" in rest ? rest.team : null,
      series: rest.series ?? [],
      standings: rest.standings
    },
    now
  );
}

const FORMED = { node: registration("closed"), teams: formation("completed"), entry: { checked_in: true } };
const PLAYING = { ...FORMED, stages: [stage()], team: ME };

describe("before the teams", () => {
  it("waits for the organizer's answer, a custom status included", () => {
    expect(step({ entry: { status: "pending" } })).toEqual({ kind: "review" });
    expect(step({ entry: { status: "waitlist" } })).toEqual({ kind: "review" });
    expect(step({ entry: { status: "insufficient_data" } })).toEqual({ kind: "incomplete" });
    expect(step({ entry: { status: "insufficient_data", status_reason: "No rank" } })).toEqual({
      kind: "incomplete",
      reason: "No rank"
    });
    expect(step({ ...FORMED, entry: { status: "pending" } })).toBeNull();
  });

  it("names the check-in ahead of an approved player", () => {
    const open = registration("open");
    expect(step({ node: open, now: START - 1 })).toEqual({
      kind: "approved",
      checkIn: { startsAt: WINDOW.starts_at }
    });
    expect(step({ node: registration("open", { schedule: [] }) })).toEqual({
      kind: "approved",
      checkIn: { startsAt: null }
    });
    expect(step({ node: registration("open", { config: {}, schedule: [] }) })).toEqual({
      kind: "approved",
      checkIn: null
    });
  });

  it("asks to check in exactly while the window is open", () => {
    const asks = { kind: "checkIn", endsAt: WINDOW.ends_at, formsTeams: true };
    expect(step({ now: START - 1 })).toMatchObject({ kind: "approved" });
    expect(step({ now: START })).toEqual(asks);
    expect(step({ now: END })).toEqual(asks);
    expect(step({ now: END + 1 })).toEqual({ kind: "checkInMissed" });
    expect(step({ node: registration("check_in", { schedule: [] }) })).toEqual({ ...asks, endsAt: null });
    // The deadline does not wait for the rosters.
    expect(step({ team: undefined })).toEqual(asks);
  });

  it("does not say a roster that signed up whole is made of whoever checked in", () => {
    const node = registration("check_in", { config: { check_in: true, intake: "team" } });
    expect(step({ node })).toMatchObject({ kind: "checkIn", formsTeams: false });
  });

  it("tells a missed check-in until play starts", () => {
    const node = registration("closed");
    expect(step({ node })).toEqual({ kind: "checkInMissed" });
    expect(step({ node, teams: null })).toEqual({ kind: "checkInMissed" });
    expect(step({ node, teams: null, stages: [stage()] })).toBeNull();
  });

  it("tells a later intake's own missed check-in while the first day is played", () => {
    expect(step({ node: registration("closed"), stages: [stage()] })).toEqual({ kind: "checkInMissed" });
  });

  it("waits for the teams once checked in, or approved with no check-in to pass", () => {
    const waits = { kind: "waitingTeams", formsTeams: true };
    expect(step({ entry: { checked_in: true } })).toEqual(waits);
    expect(step({ node: registration("closed", { config: {}, schedule: [] }) })).toEqual(waits);
  });

  it("never waits for teams nobody forms", () => {
    expect(step({ teams: null, entry: { checked_in: true } })).toEqual({
      kind: "waitingTeams",
      formsTeams: false
    });
    expect(
      step({ teams: null, node: registration("closed", { config: {}, schedule: [] }) })
    ).toEqual({ kind: "approved", checkIn: null });
  });
});

describe("once the teams are formed", () => {
  it("tells a player on none that they are a reserve, but only when the rosters are read", () => {
    expect(step(FORMED)).toEqual({ kind: "noTeam" });
    expect(step({ ...FORMED, team: undefined })).toBeNull();
    expect(step({ ...FORMED, stages: [stage({ stage_type: "individual_swiss" })] })).toBeNull();
  });

  it("names the team until its first series is known", () => {
    expect(step({ ...FORMED, team: ME })).toEqual({ kind: "team", team: ME });
    expect(step({ ...PLAYING, stages: [stage({ stage_type: "ffa_league" })] })).toBeNull();
  });

  it("leads to the live series first, else to the earliest with both seats taken", () => {
    const first = series(10, 2);
    const later = series(11, 3);
    expect(step({ ...PLAYING, series: [later, first] })).toMatchObject({
      kind: "match",
      encounter: { id: 10 },
      opponent: { name: "Beta" }
    });
    expect(
      step({ ...PLAYING, series: [first, { ...later, is_live: true }] })
    ).toMatchObject({ kind: "match", encounter: { id: 11 } });
  });

  it("waits for an opponent while the other seat is empty", () => {
    expect(step({ ...PLAYING, series: [series(10, 2, { opponent: null })] })).toMatchObject({
      kind: "waitingOpponent",
      encounter: { id: 10 }
    });
  });

  it("leaves out a stage the organizer only previews", () => {
    expect(
      step({ ...PLAYING, stages: [stage({ status: "draft", is_published: false })], series: [series(10, 1)] })
    ).toEqual({ kind: "team", team: ME });
  });
});

describe("between two rounds", () => {
  const played = (score: [number, number], round = 1) =>
    series(10, round, { status: "completed", score });

  it("tells the last result while Swiss has rounds left", () => {
    expect(step({ ...PLAYING, series: [played([2, 0])] })).toEqual({
      kind: "waitingRound",
      result: "won",
      score: "2:0",
      opponent: "Beta"
    });
    expect(step({ ...PLAYING, series: [played([0, 2])] })).toMatchObject({ result: "lost", score: "0:2" });
    expect(step({ ...PLAYING, series: [played([1, 1])] })).toMatchObject({ result: "drawn" });
  });

  it.each([
    ["the last round is played", stage(), 5],
    ["the stage is over", stage({ status: "completed" }), 1],
    ["a bracket put the team out", stage({ stage_type: "single_elimination" }), 1],
    ["a round robin has no series left", stage({ stage_type: "round_robin" }), 1]
  ])("promises nothing when %s", (_name, current, round) => {
    expect(step({ ...PLAYING, stages: [current], series: [played([0, 2], round)] })).toBeNull();
  });

  it("promises a round under a Swiss threshold only when the standings leave the team in", () => {
    const stages = [stage({ swiss_eliminate_losses: 2 })];
    const input = { ...PLAYING, stages, series: [played([0, 2])] };
    const row = (verdict: Partial<Pick<Standings, "swiss_status">>) => [
      { team_id: 1, stage_id: 7, ...verdict } as Standings
    ];
    expect(needsSwissVerdict({ stages }, 1, input.series)).toBe(true);
    expect(step(input)).toBeNull();
    expect(step({ ...input, standings: row({ swiss_status: "eliminated" }) })).toBeNull();
    expect(step({ ...input, standings: row({ swiss_status: "qualified" }) })).toBeNull();
    expect(step({ ...input, standings: row({}) })).toMatchObject({ kind: "waitingRound" });
  });

  it("promises the last round only when the standings do not have the team sit it out", () => {
    const stages = [stage()];
    const input = { ...PLAYING, stages, series: [played([2, 0], 4)] };
    const row = (byes: Partial<Pick<Standings, "bye_rounds">>) => [
      { team_id: 1, stage_id: 7, ...byes } as Standings
    ];
    expect(needsSwissVerdict({ stages }, 1, [played([2, 0], 3)])).toBe(false);
    expect(needsSwissVerdict({ stages }, 1, input.series)).toBe(true);
    expect(step(input)).toBeNull();
    expect(step({ ...input, standings: row({ bye_rounds: [5] }) })).toBeNull();
    expect(step({ ...input, standings: row({ bye_rounds: [2] }) })).toMatchObject({ kind: "waitingRound" });
    expect(step({ ...input, standings: row({}) })).toMatchObject({ kind: "waitingRound" });
  });
});

describe("nobody to lead", () => {
  it("says nothing without an entry, with one that is out, or after the tournament", () => {
    expect(step({ entry: null })).toBeNull();
    for (const status of ["withdrawn", "rejected", "banned"]) {
      expect(step({ entry: { status } })).toBeNull();
    }
    expect(step({ status: "completed" })).toBeNull();
    expect(step({ status: "archived" })).toBeNull();
  });
});
