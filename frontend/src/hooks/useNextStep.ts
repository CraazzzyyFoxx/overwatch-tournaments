"use client";

import { queryOptions, useQueries } from "@tanstack/react-query";

import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useViewerRegistrationNodes } from "@/hooks/useViewerRegistrationNode";
import {
  areTeamsFormed,
  isEntryActive,
  needsSwissVerdict,
  nextStep,
  type NextStep,
  type StepTeam
} from "@/lib/tournament/next-step";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { tournamentMyRegistrationQueryOptions } from "@/lib/tournament/registrations-query";
import { hasPlayStarted } from "@/lib/tournament/stages";
import { tournamentStandingsQueryOptions } from "@/lib/tournament/standings-query";
import { tournamentTeamsQueryOptions } from "@/lib/tournament/teams-query";
import encounterService from "@/services/encounter.service";
import type { Encounter } from "@/types/encounter.types";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { Team } from "@/types/team.types";
import type { Tournament } from "@/types/tournament.types";

export interface ViewerNextStep {
  tournament: Tournament;
  /** The registration node the step's check-in and withdrawal act on. */
  node: TournamentFlowNode | null;
  step: NextStep | null;
  /** How far the reads behind `step` are: a `null` step means "nothing to do" only once all of them answered. */
  reads: "pending" | "error" | "success";
}

/** The viewer's own series here, rosters included. Under `encounters`, so a result refreshes it with the bracket. */
function myTournamentSeriesQueryOptions(tournament: Pick<Tournament, "id" | "workspace_id">) {
  return queryOptions({
    queryKey: [
      ...tournamentQueryKeys.encounters(tournament.id, tournament.workspace_id),
      "mine"
    ] as const,
    queryFn: () =>
      encounterService.getAll(1, "", tournament.id, -1, "id", "asc", tournament.workspace_id, {
        scope: "my_team",
        entities: ["teams", "teams.players"]
      })
  });
}

/** The team the viewer is rostered on; one they only stood in for counts when there is no other. */
function teamOf(teams: readonly Team[], viewerIds: ReadonlySet<number>): StepTeam | null {
  let stoodInFor: Team | null = null;
  for (const team of teams) {
    const player = team.players?.find((item) => viewerIds.has(item.user_id));
    if (player && !player.is_substitution) return team;
    if (player) stoodInFor ??= team;
  }
  return stoodInFor;
}

/**
 * The signed-in viewer's next step in each tournament, in the order given. Every read waits for the one before it to
 * make it worth asking, so a tournament the viewer is not in costs one request.
 */
export function useNextSteps(tournaments: readonly Tournament[]): ViewerNextStep[] {
  const { user, status } = useAuthProfile();
  const viewer = status === "authenticated" ? user : null;
  // Null through hydration, like the viewer: neither is known to the server.
  const now = useMinuteClock();

  const bound = useViewerRegistrationNodes(tournaments);

  const registrations = useQueries({
    queries: tournaments.map((tournament, index) => ({
      ...tournamentMyRegistrationQueryOptions(tournament, bound[index].node),
      enabled: viewer !== null
    }))
  });

  const entries = tournaments.map((tournament, index) => {
    const { node } = bound[index];
    // The cache can outlive a sign-out; a guest has no entry whatever it holds.
    const registration = viewer ? (registrations[index]?.data ?? null) : null;
    const formed = node !== null && areTeamsFormed(tournament, node);
    return {
      tournament,
      node,
      registration,
      formed,
      hasSeries:
        isEntryActive(registration) &&
        (formed || hasPlayStarted(tournament.status, tournament.stages))
    };
  });

  const seriesReads = useQueries({
    queries: entries.map((entry) => ({
      ...myTournamentSeriesQueryOptions(entry.tournament),
      enabled: entry.hasSeries
    }))
  });

  const seated = entries.map((entry, index) => {
    const series: Encounter[] | undefined = entry.hasSeries
      ? seriesReads[index]?.data?.results
      : [];
    const viewerIds = new Set(viewer?.linkedPlayers.map((player) => player.playerId));
    if (entry.registration?.user_id != null) viewerIds.add(entry.registration.user_id);
    const team = teamOf(
      (series ?? []).flatMap((encounter) => encounter.teams.flatMap((seat) => seat.team ?? [])),
      viewerIds
    );
    return { ...entry, series, viewerIds, team };
  });

  // The rosters are heavy: only for a player whose team is made and has no series to be read off.
  const readsTeams = (entry: (typeof seated)[number]) =>
    entry.hasSeries && entry.formed && entry.series !== undefined && entry.team === null;
  const teamReads = useQueries({
    queries: seated.map((entry) => ({
      ...tournamentTeamsQueryOptions(entry.tournament),
      enabled: readsTeams(entry)
    }))
  });
  const standingsReads = useQueries({
    queries: seated.map((entry) => ({
      ...tournamentStandingsQueryOptions(entry.tournament),
      enabled:
        entry.team !== null &&
        needsSwissVerdict(entry.tournament, entry.team.id, entry.series ?? [])
    }))
  });

  return seated.map((entry, index) => {
    const { tournament, node, registration, series } = entry;
    let team: StepTeam | null | undefined = series === undefined ? undefined : entry.team;
    if (readsTeams(entry)) {
      const teams = teamReads[index]?.data?.results;
      team = teams && teamOf(teams, entry.viewerIds);
    }
    // Only what is really asked: before any intake opens there is no node, and its read is skipped for good.
    const unanswered = [
      ...bound[index].probes,
      ...(node ? [registrations[index]] : []),
      ...(entry.hasSeries ? [seriesReads[index]] : []),
      ...(readsTeams(entry) ? [teamReads[index]] : [])
    ].filter((read) => read?.data === undefined);
    return {
      tournament,
      node,
      reads: unanswered.some((read) => read?.isError)
        ? "error"
        : now === null || unanswered.length > 0
          ? "pending"
          : "success",
      step:
        now === null
          ? null
          : nextStep(
              {
                tournament,
                node,
                registration,
                team,
                series: series ?? [],
                standings: standingsReads[index]?.data
              },
              now
            )
    };
  });
}

export function useNextStep(tournament: Tournament): ViewerNextStep {
  return useNextSteps([tournament])[0];
}
