import { queryOptions } from "@tanstack/react-query";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import tournamentService from "@/services/tournament.service";
import type { Tournament } from "@/types/tournament.types";

type TournamentRef = Pick<Tournament, "id">;

/** The personal table. */
export function playerStandingsQueryOptions(tournament: TournamentRef) {
  return queryOptions({
    queryKey: tournamentQueryKeys.playerStandings(tournament.id),
    queryFn: () => tournamentService.getPlayerStandings(tournament.id)
  });
}

/** One stage's rounds. */
export function individualRoundsQueryOptions(tournament: TournamentRef, stageId: number) {
  return queryOptions({
    queryKey: tournamentQueryKeys.individualRounds(tournament.id, stageId),
    queryFn: () => tournamentService.getIndividualRounds(tournament.id, stageId)
  });
}
