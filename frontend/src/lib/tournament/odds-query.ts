import { queryOptions } from "@tanstack/react-query";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import tournamentService from "@/services/tournament.service";

/**
 * The title odds. No copy outlives the block that shows it, and no server render reads them: a page kept from before a
 * prediction opened would show what the server withholds by now.
 */
export function tournamentOddsQueryOptions(tournamentId: number) {
  return queryOptions({
    queryKey: tournamentQueryKeys.odds(tournamentId),
    queryFn: () => tournamentService.getOdds(tournamentId),
    staleTime: 0,
    gcTime: 0
  });
}
