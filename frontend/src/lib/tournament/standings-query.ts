import { queryOptions } from "@tanstack/react-query";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import tournamentService from "@/services/tournament.service";
import type { Tournament } from "@/types/tournament.types";

/** The official standings of every stage: the overview's group table and podium, on the server and in the view. */
export function tournamentStandingsQueryOptions(
  tournament: Pick<Tournament, "id" | "workspace_id">
) {
  return queryOptions({
    queryKey: tournamentQueryKeys.standings(tournament.id, tournament.workspace_id),
    queryFn: () => tournamentService.getStandings(tournament.id, tournament.workspace_id)
  });
}
