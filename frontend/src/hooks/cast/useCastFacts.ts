"use client";

import { useMemo } from "react";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { activePlayers, encounterQuery, heroCardQuery, inTime, MINUTE, ON_AIR, settled } from "@/hooks/cast/reads";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { castFacts, type CastFact } from "@/lib/cast/facts";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import encounterService from "@/services/encounter.service";
import workspaceService from "@/services/workspace.service";
import type { CastMark } from "@/types/cast.types";
import type { UserDraftCard } from "@/types/user.types";

/** For the length of a match, and one more try: a fact that did not load is only one fact less. */
const QUIET = { ...ON_AIR, retry: 1, staleTime: 30 * MINUTE, refetchInterval: false } as const;

const NO_FACTS: CastFact[] = [];
const NO_MARKS: CastMark[] = [];

/** Module-level: `useQueries` re-runs an inline `combine` on every render. */
function combineCards(results: UseQueryResult<{ userId: number; card: UserDraftCard }>[]) {
  return {
    cards: Object.fromEntries(results.flatMap(({ data }) => (data ? [[data.userId, data.card] as const] : []))),
    settled: results.every(settled)
  };
}

/** What to say about the match on air, else about the next one; `null` while it is being read. */
export function useCastFacts(state: ReceivedCastState): CastFact[] | null {
  const { workspace_id: workspaceId, tournament_id: tournamentId } = state;
  const encounterId = state.encounter_id ?? state.next_encounter_id;
  const marks = state.encounter_id === null ? NO_MARKS : state.marks;
  const t = useTranslations("cast.panel.facts");
  const roundLabel = useBracketRoundLabel({ spoken: true });

  const encounter = useQuery({ ...encounterQuery(encounterId), ...QUIET });
  // The panel's list of matches reads and refreshes the same key.
  const encounters = useQuery({
    ...QUIET,
    queryKey: tournamentQueryKeys.encounters(tournamentId ?? 0, workspaceId),
    queryFn: inTime(() => encounterService.getAll(1, "", tournamentId, -1, undefined, undefined, workspaceId)),
    enabled: tournamentId !== null && encounterId !== null
  });
  const match = encounter.data;
  const workspace = useQuery({
    ...QUIET,
    queryKey: adminQueryKeys.workspace(workspaceId),
    queryFn: inTime(() => workspaceService.getById(workspaceId)),
    enabled: match !== undefined
  });
  const rosters = useMemo(
    () =>
      Object.fromEntries(
        (match?.teams ?? []).flatMap((seat) =>
          seat.team_id === null ? [] : [[seat.team_id, activePlayers(seat)] as const]
        )
      ),
    [match]
  );
  const userIds = [...new Set(Object.values(rosters).flatMap((players) => players.map((player) => player.user_id)))];
  const { cards, settled: cardsSettled } = useQueries({
    queries: userIds.map((userId) => ({
      ...heroCardQuery(workspaceId, match?.discipline ?? "", userId),
      ...QUIET
    })),
    combine: combineCards
  });

  // All at once: a list that grows line by line moves the buttons under the caster's finger.
  const ready =
    encounterId === null ||
    (settled(encounter) && settled(encounters) && (match === undefined || (settled(workspace) && cardsSettled)));
  const matches = encounters.data?.results;
  const community = workspace.data?.name ?? null;
  return useMemo(() => {
    if (!ready) return null;
    if (!match) return NO_FACTS;
    return castFacts({ match, encounters: matches ?? [], marks, rosters, cards, community }, roundLabel, t);
  }, [ready, match, matches, marks, rosters, cards, community, roundLabel, t]);
}
