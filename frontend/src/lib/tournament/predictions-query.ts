import { keepPreviousData, queryOptions } from "@tanstack/react-query";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import tournamentService from "@/services/tournament.service";

export const PREDICTIONS_PER_PAGE = 20;

export function tournamentPredictionsQueryOptions(tournamentId: number, viewer: string) {
  return queryOptions({
    queryKey: tournamentQueryKeys.predictionSummary(tournamentId, viewer),
    queryFn: () => tournamentService.getPredictions(tournamentId)
  });
}

export function predictionLeaderboardQueryOptions(tournamentId: number, page: number) {
  return queryOptions({
    queryKey: tournamentQueryKeys.predictionLeaderboard(tournamentId, page),
    queryFn: () =>
      tournamentService.getPredictionLeaderboard(tournamentId, page, PREDICTIONS_PER_PAGE),
    placeholderData: keepPreviousData
  });
}

export function workspacePredictionLeaderboardQueryOptions(workspaceId: number, page: number) {
  return queryOptions({
    queryKey: tournamentQueryKeys.workspacePredictionLeaderboard(workspaceId, page),
    queryFn: () =>
      tournamentService.getWorkspacePredictionLeaderboard(workspaceId, page, PREDICTIONS_PER_PAGE),
    placeholderData: keepPreviousData
  });
}
