"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { bracketRoundShape, buildRoundGroups, orderEliminationRounds } from "@/lib/bracket/view";
import { useTournamentQuery } from "@/hooks/useTournamentClientData";
import { FFA_STAGE_TYPES } from "@/lib/bracket/projection";
import { UNKNOWN_ROUND_SHAPE, type BracketRoundShape } from "@/lib/bracket/round-name";
import { getPublicPageQueryPresentation } from "@/lib/public-page-query-presentation";
import { tournamentCharacterPlaytimeQueryOptions } from "@/lib/tournament/character-playtime-query";
import { tournamentRegistrationsQueryOptions } from "@/lib/tournament/registrations-query";
import { pickCurrentStage } from "@/lib/tournament/stages";
import { tournamentStandingsQueryOptions } from "@/lib/tournament/standings-query";
import { tournamentTeamsQueryOptions } from "@/lib/tournament/teams-query";

import { useFfaStageLobbies } from "../_hooks/useFfaStageLobbies";
import { useLivePollMs } from "../_hooks/useLivePollMs";
import { useTournamentStreamsQuery } from "../_hooks/useTournamentStreams";
import { bracketEncountersQueryOptions } from "../bracket/bracketData";
import { countLiveTeamChannels } from "../bracket/bracketLiveStreams";
import {
  ELIMINATION_TYPES,
  GROUP_TYPES,
  overviewVariant,
  podiumNeedsStandings as needsStandings
} from "./tournamentOverview.model";

/**
 * Everything the overview reads, in one place: the six queries the three
 * compositions share plus the derivations that hang off more than one of them.
 *
 * Every key and fetcher below is deliberately the same as the page that owns
 * the tab it belongs to, so the overview reuses those cache entries instead of
 * paying for a second copy of the roster, the bracket or the standings. The
 * route reads the same options on the server (`prefetchOverview`): a read added
 * here for the first screens belongs there too.
 */
export function useTournamentOverviewData(tournamentId: number, slug: string) {
  const tournamentQuery = useTournamentQuery(slug);
  const tournament = tournamentQuery.data;
  const variant = tournament ? overviewVariant(tournament) : null;
  // Without the overview every read below is off, so the stand-in scope is never asked for.
  const scope = {
    id: tournamentId,
    workspace_id: tournament?.workspace_id ?? 0,
    discipline: tournament?.discipline ?? "",
    status: tournament?.status ?? "announcement",
    flow_nodes: tournament?.flow_nodes ?? []
  } as const;

  // Memoised for its identity, not its cost: `stageId`/`stageType` below are
  // read off this object and feed the `stageEncounters`/`roundGroups`
  // dependency arrays, and a value re-derived every render is one the compiler
  // has to treat as free to change underneath those memos.
  const stage = useMemo(
    () => (tournament ? pickCurrentStage(tournament.stages, tournament.status) : null),
    [tournament]
  );
  const showsGroupTable =
    variant !== "registration" && stage !== null && GROUP_TYPES[stage.stage_type] === true;
  // An FFA league has neither a bracket nor duel standings: its lobby tables
  // are the stage, and the encounter list never answers a lobby.
  const showsFfaTable =
    variant !== "registration" && stage !== null && FFA_STAGE_TYPES.includes(stage.stage_type);

  // `TournamentParticipantsPage`'s own list, so the two sections share one cache entry instead of each paying for
  // the roster.
  const registrationsQuery = useQuery({
    ...tournamentRegistrationsQueryOptions(scope),
    enabled: tournament !== undefined && variant === "registration"
  });

  const encountersQuery = useQuery({
    ...bracketEncountersQueryOptions(scope),
    refetchInterval: useLivePollMs(scope.status),
    enabled: tournament !== undefined && variant !== "registration"
  });

  const podiumNeedsStandings =
    variant === "completed" &&
    needsStandings(tournament?.stages ?? [], stage, encountersQuery.data?.results ?? []);
  const standingsQuery = useQuery({
    ...tournamentStandingsQueryOptions(scope),
    enabled: tournament !== undefined && (showsGroupTable || podiumNeedsStandings)
  });

  // The champion's battletags come off the roster entity, which the encounters
  // read does not carry.
  const teamsQuery = useQuery({
    ...tournamentTeamsQueryOptions(scope),
    enabled: tournament !== undefined && variant === "completed"
  });

  // Every FFA stage's lobbies (the stage reads are per stage): the current
  // stage's tables are cut from them below, and the encounter list never
  // answers a lobby.
  const ffa = useFfaStageLobbies(tournament, variant !== null && variant !== "registration");

  const heroesQuery = useQuery({
    ...tournamentCharacterPlaytimeQueryOptions(scope),
    enabled: variant === "completed"
  });

  const streamsQuery = useTournamentStreamsQuery(variant === "live" ? tournamentId : undefined);

  // Memoised so the empty fallback keeps one identity: a fresh `[]` per render
  // would re-run every memo below that depends on it.
  const encounters = useMemo(() => encountersQuery.data?.results ?? [], [encountersQuery.data]);
  const registrationList = registrationsQuery.data ?? null;
  // Empty whenever the organizer hid the list — the summary below still renders,
  // because its numbers ride the same envelope rather than these rows.
  const registrations = registrationList?.registrations ?? [];
  const standings = standingsQuery.data ?? [];
  const teams = teamsQuery.data ? teamsQuery.data.results : [];
  const allFfaLobbies = ffa.lobbies;
  const ffaLobbies = useMemo(
    () => (showsFfaTable ? allFfaLobbies.filter((lobby) => lobby.stage_id === stage?.id) : []),
    [allFfaLobbies, showsFfaTable, stage?.id]
  );

  const stageId = stage?.id ?? null;
  const stageEncounters = useMemo(
    () =>
      stageId === null ? [] : encounters.filter((encounter) => encounter.stage_id === stageId),
    [encounters, stageId]
  );
  // Play order (upper → lower → finals), so the window ends on the decider at
  // the right — `buildRoundGroups` interleaves by depth and would put the
  // grand final in the middle of the lower bracket.
  const stageType = stage?.stage_type;
  const roundGroups = useMemo(
    () =>
      stageType !== undefined && ELIMINATION_TYPES[stageType] === true
        ? orderEliminationRounds(stageEncounters, stageType).groups
        : buildRoundGroups(stageEncounters),
    [stageEncounters, stageType]
  );
  // Per stage, because "Latest results" spans stages: a group stage's highest
  // round is not a Grand Final, and naming it one would contradict the bracket.
  const roundShapeByStage = useMemo(() => {
    const byStage: Record<number, BracketRoundShape> = {};
    for (const item of tournament?.stages ?? []) {
      byStage[item.id] = bracketRoundShape(
        item.stage_type,
        encounters.filter((encounter) => encounter.stage_id === item.id)
      );
    }
    return byStage;
  }, [encounters, tournament?.stages]);
  const roundShape =
    (stageId === null ? undefined : roundShapeByStage[stageId]) ?? UNKNOWN_ROUND_SHAPE;

  const liveTeamChannels = useMemo(
    () => countLiveTeamChannels(streamsQuery.data),
    [streamsQuery.data]
  );

  const stageStandings = stage ? standings.filter((row) => row.stage_id === stage.id) : [];
  // Which of the two stage cards the branch columns get. Booleans rather than
  // "is the element null", because the completed branch falls back to the match
  // block only when neither of them drew anything.
  const hasMiniBracket = stage !== null && !showsGroupTable && roundGroups.length > 0;
  const hasGroupTable = showsGroupTable && stage !== null && stageStandings.length > 0;
  const hasFfaTable = ffaLobbies.some((lobby) => lobby.rows.length > 0);

  const topHeroes = heroesQuery.data
    ? [...heroesQuery.data.results]
        .sort((left, right) => right.playtime - left.playtime)
        .slice(0, 8)
    : [];

  // The primary query per branch: what the page cannot be drawn without.
  const primary = variant === "registration" ? registrationsQuery : encountersQuery;
  const presentation = getPublicPageQueryPresentation({
    data: primary.data,
    itemCount:
      variant === "registration"
        ? // The count, not the rows: a hidden list ships zero rows and a real
          // total, and an empty state over "48 registered" would be a lie.
          (registrationList?.total ?? registrations.length)
        : encounters.length,
    isPending: primary.isPending,
    isError: primary.isError,
    isFetching: primary.isFetching
  });

  return {
    tournamentQuery,
    tournament,
    variant,
    stage,
    stageId,
    podiumNeedsStandings,
    encounters,
    registrationList,
    registrations,
    standings,
    teams,
    topHeroes,
    stageEncounters,
    stageStandings,
    ffaLobbies,
    roundGroups,
    roundShapeByStage,
    roundShape,
    liveTeamChannels,
    hasMiniBracket,
    hasGroupTable,
    hasFfaTable,
    primary,
    presentation
  };
}
