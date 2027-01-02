import { queryOptions } from "@tanstack/react-query";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import flowService from "@/services/flow.service";
import type { Tournament } from "@/types/tournament.types";

/** The public flow graph with its results. */
export function flowQueryOptions(tournament: Pick<Tournament, "id">) {
  return queryOptions({
    queryKey: tournamentQueryKeys.flow(tournament.id),
    queryFn: () => flowService.get(tournament.id)
  });
}
