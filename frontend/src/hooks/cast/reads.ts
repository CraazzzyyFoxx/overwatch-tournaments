import type { UseQueryResult } from "@tanstack/react-query";

import { adminQueryKeys } from "@/lib/admin/query-keys";
import { isNotFoundError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import encounterService from "@/services/encounter.service";
import userService from "@/services/user.service";
import workspaceService from "@/services/workspace.service";
import type { EncounterTeam } from "@/types/encounter.types";

export const MINUTE = 60_000;
/** A connection that hangs is a failure too: the browser itself would wait for minutes. */
const READ_TIMEOUT_MS = 15_000;

export function inTime<T>(read: () => Promise<T>): () => Promise<T> {
  return () =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The read took too long")), READ_TIMEOUT_MS);
      read()
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
}

/** Nobody watches a broadcast page to press "retry", and a toast on air is worse than any stale number. */
export const ON_AIR = {
  retry: (_: number, error: unknown) => !isNotFoundError(error),
  retryDelay: (attempt: number) => Math.min(1000 * 2 ** attempt, 30_000),
  meta: { suppressErrorToast: true }
};

/** Read, or tried at least once: a picture may be drawn without it. */
export const settled = (query: Pick<UseQueryResult, "data" | "failureCount" | "isError">) =>
  query.data !== undefined || query.failureCount > 0 || query.isError;

/** The community as its broadcast needs it: its games, colour and logo. */
export function workspaceQuery(workspaceId: number) {
  return {
    ...ON_AIR,
    queryKey: adminQueryKeys.workspace(workspaceId),
    queryFn: inTime(() => workspaceService.getById(workspaceId)),
    staleTime: 5 * MINUTE
  };
}

export function encounterQuery(encounterId: number | null) {
  return {
    ...ON_AIR,
    queryKey: encounterQueryKeys.detail(encounterId),
    queryFn: inTime(() => encounterService.getEncounter(encounterId!)),
    enabled: encounterId !== null,
    refetchInterval: MINUTE / 2
  };
}

export function heroCardQuery(workspaceId: number, discipline: string, userId: number) {
  return {
    ...ON_AIR,
    queryKey: castQueryKeys.characters(workspaceId, discipline, userId),
    queryFn: inTime(async () => ({ userId, card: await userService.getDraftCard(userId, discipline, workspaceId) })),
    staleTime: 30 * MINUTE
  };
}

/** The players on the field: whoever was replaced has left it. */
export function activePlayers(seat: Pick<EncounterTeam, "team">) {
  const players = seat.team?.players ?? [];
  const replaced = new Set(players.flatMap((player) => (player.is_substitution ? (player.related_player_id ?? []) : [])));
  return players.filter((player) => !replaced.has(player.id));
}
