import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAuthProfile } from "@/hooks/useAuthProfile";
import { tournamentPredictionsQueryOptions } from "@/lib/tournament/predictions-query";
import { tournamentTeamsQueryOptions } from "@/lib/tournament/teams-query";
import type { Tournament } from "@/types/tournament.types";

const GUEST = "guest";

/**
 * Whose predictions to read: the account, `"guest"`, or `null` until that is known. A failed profile read is not a
 * guest: the cookie still answers with the account's own picks.
 */
export function usePredictionViewer(): string | null {
  const { status, user } = useAuthProfile();
  if (user) return String(user.id ?? user.username);
  return status === "anonymous" ? GUEST : null;
}

/**
 * The podium predictions, read once it is known who asks: the answer carries the viewer's own picks, and a guest's
 * copy would offer someone who has predicted an empty form.
 */
export function useTournamentPredictions(tournamentId: number | undefined) {
  const viewer = usePredictionViewer();
  const { data, isPending, isError, error, isFetching, refetch } = useQuery({
    ...tournamentPredictionsQueryOptions(tournamentId ?? -1, viewer ?? GUEST),
    enabled: tournamentId !== undefined && viewer !== null
  });
  // The server and the hydrating render never know the viewer, so both draw no prediction, whatever is cached.
  return { data: viewer === null ? undefined : data, isPending, isError, error, isFetching, refetch };
}

/**
 * The names of the teams a prediction is made of. A cached roster can be older than the field: a team it lacks is
 * asked for once more, and `isError` says that some still have no name.
 */
export function usePredictionTeams(
  tournament: Tournament,
  teamIds: readonly number[],
  enabled = true
) {
  const { data, isError, error, isFetching, refetch } = useQuery({
    ...tournamentTeamsQueryOptions(tournament),
    enabled
  });
  const teams = useMemo(
    () => (data ? new Map(data.results.map((team) => [team.id, team])) : undefined),
    [data]
  );
  const incomplete = enabled && teams !== undefined && teamIds.some((id) => !teams.has(id));
  const [askedAgain, setAskedAgain] = useState(false);
  useEffect(() => {
    if (incomplete) void refetch().finally(() => setAskedAgain(true));
  }, [incomplete, refetch]);

  return {
    teams,
    isError: teams === undefined ? isError : incomplete && askedAgain,
    error,
    isFetching,
    refetch
  };
}
