import type { QueryClient } from "@tanstack/react-query";

import { FFA_STAGE_TYPES } from "@/lib/bracket/projection";
import { catalogListQueryOptions } from "@/lib/catalog/query-options";
import { disciplineMetadataQueryOptions } from "@/lib/site/discipline-query";
import { tournamentCharacterPlaytimeQueryOptions } from "@/lib/tournament/character-playtime-query";
import { ffaStageQueryOptions } from "@/lib/tournament/ffa-stage-query";
import { draftFormationNode, listedRegistrationNode } from "@/lib/tournament/flow-nodes";
import {
  tournamentDraftQueryOptions,
  tournamentMomentsQueryOptions,
  tournamentPickBanOutcomesQueryOptions,
  tournamentPlayerStatsQueryOptions
} from "@/lib/tournament/insights-query";
import { tournamentRegistrationsQueryOptions } from "@/lib/tournament/registrations-query";
import { pickCurrentStage } from "@/lib/tournament/stages";
import { tournamentStandingsQueryOptions } from "@/lib/tournament/standings-query";
import { displayStatus, getTournamentStatusMeta } from "@/lib/tournament/status";
import { tournamentTeamsQueryOptions } from "@/lib/tournament/teams-query";
import type { Encounter } from "@/types/encounter.types";
import type { Tournament } from "@/types/tournament.types";

import {
  GROUP_TYPES,
  overviewVariant,
  podiumNeedsStandings
} from "../_views/tournamentOverview.model";
import { bracketEncountersQueryOptions } from "../bracket/bracketData";

/**
 * Reads on the server what the overview of the tournament's phase is drawn from: `useTournamentOverviewData` and
 * `useTournamentInsights` find it under the same options. The viewer's own registration and prediction are not here:
 * this render is not the viewer's. Nor are the title odds: `tournamentOddsQueryOptions` says why.
 */
export async function prefetchOverview(
  queryClient: QueryClient,
  tournament: Tournament
): Promise<void> {
  const variant = overviewVariant(tournament);
  // The role icons of every composition.
  const metadata = queryClient.prefetchQuery(
    disciplineMetadataQueryOptions(tournament.workspace_id, tournament.discipline)
  );

  if (variant === "registration") {
    await Promise.all([
      metadata,
      listedRegistrationNode(tournament)
        ? queryClient.prefetchQuery(tournamentRegistrationsQueryOptions(tournament))
        : null,
      draftFormationNode(tournament)?.status === "forming"
        ? queryClient.prefetchQuery(tournamentDraftQueryOptions(tournament))
        : null
    ]);
    return;
  }

  const completed = variant === "completed";
  const stage = pickCurrentStage(tournament.stages, tournament.status);
  const needsStandings = (encounters: readonly Encounter[]) =>
    (stage !== null && GROUP_TYPES[stage.stage_type] === true) ||
    (completed && podiumNeedsStandings(tournament.stages, stage, encounters));
  const readStandings = () =>
    queryClient.prefetchQuery(tournamentStandingsQueryOptions(tournament));
  const standingsKnown = needsStandings([]);
  const encounters = bracketEncountersQueryOptions(tournament);
  // Only the matches say whether a third-place one was played, whose result is in the standings.
  const readEncounters = async () => {
    await queryClient.prefetchQuery(encounters);
    const played = queryClient.getQueryData(encounters.queryKey)?.results ?? [];
    if (!standingsKnown && needsStandings(played)) await readStandings();
  };
  // The layout's boundary seeds the matches while the header quotes how many are played.
  const matchesSeeded = getTournamentStatusMeta(displayStatus(tournament)).variant === "live";

  await Promise.all([
    metadata,
    standingsKnown ? readStandings() : null,
    ...(matchesSeeded
      ? []
      : [
          readEncounters(),
          ...tournament.stages
            .filter((item) => FFA_STAGE_TYPES.includes(item.stage_type))
            .map((item) => queryClient.prefetchQuery(ffaStageQueryOptions(tournament.id, item.id)))
        ]),
    queryClient.prefetchQuery(tournamentTeamsQueryOptions(tournament)),
    queryClient.prefetchQuery(tournamentPickBanOutcomesQueryOptions(tournament)),
    // The names in the list of bans.
    queryClient.prefetchQuery(catalogListQueryOptions(tournament.discipline, "character")),
    ...(completed
      ? [
          queryClient.prefetchQuery(tournamentPlayerStatsQueryOptions(tournament)),
          queryClient.prefetchQuery(tournamentMomentsQueryOptions(tournament)),
          queryClient.prefetchQuery(tournamentCharacterPlaytimeQueryOptions(tournament)),
          draftFormationNode(tournament)
            ? queryClient.prefetchQuery(tournamentDraftQueryOptions(tournament))
            : null
        ]
      : [])
  ]);
}
