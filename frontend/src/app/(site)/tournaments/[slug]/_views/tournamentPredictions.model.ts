import { kindOf } from "@/lib/flow/kinds";
import type { Standings, Tournament, TournamentPredictions } from "@/types/tournament.types";

type Votes = { team_id: number; count: number };

export type PodiumStep = {
  place: number;
  /** Who stands on it: nobody where every team voted for stands higher, several where a finished tournament shares it. */
  teamIds: number[];
  /** How many people put them on this place. */
  votes: number;
  /** The other teams people put on it, the most voted first. */
  rest: Votes[];
};

function podium(
  { places, shares }: Pick<TournamentPredictions, "places" | "shares">,
  standing: (place: number, votes: readonly Votes[]) => number[]
): PodiumStep[] {
  return Array.from({ length: places }, (_, index) => {
    const place = index + 1;
    const all = (shares ?? [])
      .filter((row) => row.place === place)
      .sort((left, right) => right.count - left.count);
    const teamIds = standing(place, all);
    return {
      place,
      teamIds,
      votes: all.reduce((sum, row) => sum + (teamIds.includes(row.team_id) ? row.count : 0), 0),
      rest: all.filter((row) => !teamIds.includes(row.team_id))
    };
  });
}

/** The podium the votes make: a place goes to its most voted team that does not already stand higher, or to nobody. */
export function votedPodium(
  predictions: Pick<TournamentPredictions, "places" | "shares">
): PodiumStep[] {
  const taken = new Set<number>();
  return podium(predictions, (_, votes) => {
    const leader = votes.find((row) => !taken.has(row.team_id));
    if (!leader) return [];
    taken.add(leader.team_id);
    return [leader.team_id];
  });
}

/** Whether the standings say how the tournament ends: a final table gives the places itself, and the page reads none. */
export function endsInStandings(tournament: Pick<Tournament, "flow_nodes">): boolean {
  return !tournament.flow_nodes?.some((node) => kindOf(node) === "leaderboard");
}

/**
 * The podium a finished tournament ended with, `null` while a place has nobody. A team's place follows the rule its
 * points were counted by (`participant_result`): the overall position in the last stage that ranked it, or the page
 * would call a pick right that earned nothing.
 *
 * shortcut: a winner without a single regular player has a place and still earns nothing; have the server send the
 * places if a tournament ever ends that way.
 */
export function finalPodium(
  predictions: Pick<TournamentPredictions, "places" | "shares" | "team_ids">,
  standings: readonly Pick<Standings, "team_id" | "stage_id" | "stage" | "overall_position">[]
): PodiumStep[] | null {
  const placed = new Map(
    standings
      .filter((row) => row.overall_position > 0)
      .sort(
        (left, right) =>
          (left.stage?.order ?? -1) - (right.stage?.order ?? -1) ||
          (left.stage_id ?? 0) - (right.stage_id ?? 0)
      )
      .map((row) => [row.team_id, row.overall_position] as const)
  );
  const steps = podium(predictions, (place) =>
    predictions.team_ids.filter((id) => placed.get(id) === place)
  );
  return steps.every((step) => step.teamIds.length > 0) ? steps : null;
}
