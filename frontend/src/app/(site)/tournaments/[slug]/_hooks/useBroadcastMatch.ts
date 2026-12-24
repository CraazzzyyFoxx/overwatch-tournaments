"use client";

import { notifyManager, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

import type { OnAirMatches } from "@/hooks/cast/useTournamentCast";
import { duelSeats } from "@/lib/encounter/seats";
import { isEncounterCompleted } from "@/lib/encounter/status";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import type { Encounter } from "@/types/encounter.types";
import type { PaginatedResponse } from "@/types/pagination.types";
import type { Tournament } from "@/types/tournament.types";

/** The match the broadcast player is captioned with. */
export interface BroadcastMatch {
  encounterId: number;
  onAir: boolean;
  first: string;
  second: string;
  /** The map being played; `null` when it is not known or the series is over. */
  map: number | null;
}

/**
 * The encounter out of whichever list a section of the page has loaded. A list
 * gone stale with nobody re-reading it no longer knows which map is played.
 */
function loadedEncounter(
  queryClient: QueryClient,
  tournament: Pick<Tournament, "id" | "workspace_id">,
  encounterId: number | null
): Encounter | null {
  if (encounterId === null) return null;
  const lists = queryClient
    .getQueryCache()
    .findAll({ queryKey: tournamentQueryKeys.encounters(tournament.id, tournament.workspace_id) })
    .filter(({ state }) => !(state.isInvalidated && state.fetchStatus === "idle"))
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const list of lists) {
    const data = list.state.data as PaginatedResponse<Encounter> | undefined;
    const encounter = data?.results.find((row) => row.id === encounterId);
    if (encounter) return encounter;
  }
  return null;
}

/** 1-based. shortcut: a drawn map counts only in a list read with games; the bracket's has none, so it lags by one. */
function currentMap(encounter: Encounter): number | null {
  const [one, two] = duelSeats(encounter.teams);
  const confirmed = (encounter.games ?? []).filter((game) => game.state === "confirmed").length;
  const map = Math.max(confirmed, (one?.score ?? 0) + (two?.score ?? 0)) + 1;
  return isEncounterCompleted(encounter) || map > encounter.best_of ? null : map;
}

/**
 * The match on air, else the next one, named from the encounters the page
 * already holds. It reads the cache and requests nothing: hundreds of viewers
 * keep this page open, and a caption is not worth a read from each.
 */
export function useBroadcastMatch(
  tournament: Pick<Tournament, "id" | "workspace_id">,
  air: OnAirMatches
): BroadcastMatch | null {
  const queryClient = useQueryClient();
  const encounterId = air.encounterId ?? air.nextEncounterId;
  const encounter = useSyncExternalStore(
    useCallback(
      (onChange: () => void) => queryClient.getQueryCache().subscribe(notifyManager.batchCalls(onChange)),
      [queryClient]
    ),
    () => loadedEncounter(queryClient, tournament, encounterId),
    () => null
  );
  const [one, two] = duelSeats(encounter?.teams);
  if (encounter === null || !one || !two) return null;
  return {
    encounterId: encounter.id,
    onAir: air.encounterId !== null,
    first: one.name,
    second: two.name,
    map: air.encounterId === null ? null : currentMap(encounter)
  };
}
