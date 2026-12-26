import { describe, expect, it } from "vitest";

import type { Standings, Tournament, TournamentPredictions } from "@/types/tournament.types";

import { endsInStandings, finalPodium, votedPodium } from "./tournamentPredictions.model";

const share = (place: number, team_id: number, count: number) => ({ place, team_id, count });

describe("votedPodium", () => {
  it("gives each place to its most voted team, whatever order the votes came in", () => {
    const steps = votedPodium({
      places: 2,
      shares: [share(1, 2, 1), share(1, 1, 3), share(2, 2, 4)]
    });

    expect(steps).toMatchObject([
      { place: 1, teamIds: [1], votes: 3, rest: [{ team_id: 2, count: 1 }] },
      { place: 2, teamIds: [2], votes: 4, rest: [] }
    ]);
  });

  it("does not stand one team on two steps: the next by votes takes the lower one", () => {
    const steps = votedPodium({
      places: 2,
      shares: [share(1, 7, 5), share(1, 8, 1), share(2, 7, 3), share(2, 9, 2)]
    });

    expect(steps[1]).toMatchObject({ teamIds: [9], votes: 2, rest: [{ team_id: 7, count: 3 }] });
  });

  it("leaves a step empty where everybody voted for stands higher, and where nobody voted", () => {
    const steps = votedPodium({ places: 3, shares: [share(1, 7, 1), share(2, 7, 1)] });

    expect(steps.map((step) => step.teamIds)).toEqual([[7], [], []]);
    expect(steps[1]).toMatchObject({ votes: 0, rest: [{ team_id: 7, count: 1 }] });
    expect(steps[2]).toMatchObject({ votes: 0, rest: [] });
  });
});

it("takes the places from the standings unless a final table gives them", () => {
  const flow = (...kinds: string[]) =>
    ({ flow_nodes: kinds.map((kind) => ({ kind })) }) as Pick<Tournament, "flow_nodes">;

  expect(endsInStandings(flow("formation", "stage"))).toBe(true);
  expect(endsInStandings(flow("formation", "stage", "leaderboard"))).toBe(false);
});

describe("finalPodium", () => {
  const VOTES: Pick<TournamentPredictions, "places" | "shares" | "team_ids"> = {
    places: 3,
    team_ids: [1, 2, 3, 4],
    shares: [share(1, 2, 3), share(1, 1, 2), share(3, 3, 1), share(3, 4, 2), share(3, 1, 1)]
  };
  const placed = (places: Record<number, number>, stage = { id: 20, order: 1 }) =>
    Object.entries(places).map(([id, overall_position]) => ({
      team_id: Number(id),
      stage_id: stage.id,
      stage: stage as Standings["stage"],
      overall_position
    }));

  it("stands the real top three and counts who put them there, sharing a step where a place is shared", () => {
    const steps = finalPodium(VOTES, placed({ 1: 1, 2: 2, 3: 3, 4: 3 }));

    expect(steps).toMatchObject([
      { teamIds: [1], votes: 2, rest: [{ team_id: 2, count: 3 }] },
      { teamIds: [2], votes: 0, rest: [] },
      { teamIds: [3, 4], votes: 3, rest: [{ team_id: 1, count: 1 }] }
    ]);
  });

  it("stands nobody whose teams were not the predicted ones", () => {
    const steps = finalPodium(VOTES, placed({ 1: 1, 2: 2, 3: 3, 99: 1 }));

    expect(steps?.[0].teamIds).toEqual([1]);
  });

  it.each([
    ["by its order", { id: 30, order: 0 }],
    ["by its id where the order is the same", { id: 10, order: 1 }]
  ])("takes a team's place from the last stage that ranked it, %s", (_, earlier) => {
    const last = placed({ 1: 3, 2: 1, 3: 2, 4: 0 });
    const before = placed({ 1: 1, 2: 2, 3: 3, 4: 3 }, earlier);

    for (const standings of [
      [...last, ...before],
      [...before, ...last]
    ]) {
      const steps = finalPodium(VOTES, standings);
      // The last stage did not rank team 4, so its earlier place stands.
      expect(steps?.map((step) => step.teamIds)).toEqual([[2], [3], [1, 4]]);
    }
  });

  it("is not known while a place has nobody", () => {
    expect(finalPodium(VOTES, placed({ 1: 1, 2: 2, 3: 0 }))).toBeNull();
  });
});
