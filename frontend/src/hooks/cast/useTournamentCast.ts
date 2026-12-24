"use client";

import { useQueryClient } from "@tanstack/react-query";
import { createContext, useMemo, useRef, useState } from "react";

import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import type { CastObs, CastState, TournamentCast } from "@/types/cast.types";
import type { TournamentStreams } from "@/types/stream.types";

/** Which matches of the tournament the community's broadcast shows. */
export interface OnAirMatches {
  encounterId: number | null;
  nextEncounterId: number | null;
}

/** What the broadcast does with one match. */
export type AirState = "onAir" | "nextOnAir";

export function airStateOf(air: OnAirMatches | undefined, encounterId: number): AirState | null {
  if (air?.encounterId === encounterId) return "onAir";
  return air?.nextEncounterId === encounterId ? "nextOnAir" : null;
}

/** The tournament shell subscribes once and every section reads it here; outside the shell nothing is on air. */
export const OnAirContext = createContext<OnAirMatches>({ encounterId: null, nextEncounterId: null });

/**
 * What the community's broadcast shows of this tournament, live and with no
 * request of its own: the streams read brings the first answer, the topic every
 * change. An undefined `tournamentId` (not running) keeps the topic closed.
 */
export function useTournamentCast({
  tournamentId,
  workspaceId,
  streams
}: {
  tournamentId: number | undefined;
  workspaceId: number | undefined;
  streams: TournamentStreams | undefined;
}): OnAirMatches {
  const queryClient = useQueryClient();
  const [live, setLive] = useState<TournamentCast | null>(null);
  const revision = useRef(0);
  const enabled = tournamentId !== undefined && workspaceId !== undefined;

  useRealtimeTopic<CastState | CastObs>(
    enabled ? `workspace:${workspaceId}:cast` : null,
    (event) => {
      if (event.event_type !== "cast.updated" || tournamentId === undefined) return;
      const state = event.data as CastState;
      if (state.revision < revision.current) return;
      revision.current = state.revision;
      // The community casts one tournament at a time: another one on air takes this one off.
      const here = state.tournament_id === tournamentId;
      const cast: TournamentCast = {
        encounter_id: here ? state.encounter_id : null,
        next_encounter_id: here ? state.next_encounter_id : null
      };
      setLive((known) =>
        known?.encounter_id === cast.encounter_id && known.next_encounter_id === cast.next_encounter_id
          ? known
          : cast
      );
      // So that dropping `live` on a reconnect falls back to the last known match, not to the one the page opened with.
      const key = tournamentQueryKeys.streams(tournamentId);
      queryClient.setQueryData<TournamentStreams>(key, (known) => known && { ...known, cast }, {
        updatedAt: queryClient.getQueryState(key)?.dataUpdatedAt
      });
    },
    [],
    // The topic keeps no history. The shell re-reads the streams on a reconnect, and that read must win over an event
    // from before the gap. While connected the event wins: the read may come from the edge cache, seconds old.
    () => {
      revision.current = 0;
      setLive(null);
    }
  );

  const cast = enabled ? (live ?? streams?.cast) : null;
  const encounterId = cast?.encounter_id ?? null;
  const nextEncounterId = cast?.next_encounter_id ?? null;
  return useMemo(() => ({ encounterId, nextEncounterId }), [encounterId, nextEncounterId]);
}
