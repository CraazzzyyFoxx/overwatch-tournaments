import { useQuery } from "@tanstack/react-query";

import { useAuthProfile } from "@/hooks/useAuthProfile";
import { tournamentPredictionsQueryOptions } from "@/lib/tournament/predictions-query";

/**
 * The podium predictions, read once it is known who asks: the answer carries the viewer's own picks, and a guest's
 * copy would offer someone who has predicted an empty form.
 */
export function useTournamentPredictions(tournamentId: number | undefined) {
  const { status } = useAuthProfile();
  const viewerKnown = status !== "idle" && status !== "loading";
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    ...tournamentPredictionsQueryOptions(tournamentId ?? -1),
    enabled: tournamentId !== undefined && viewerKnown
  });
  // The server and the hydrating render always see "idle", so both draw no prediction, whatever is cached.
  return { data: viewerKnown ? data : undefined, isPending, isError, isFetching, refetch };
}
