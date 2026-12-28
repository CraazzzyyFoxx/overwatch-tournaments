"use client";

import { useQueries, type UseQueryResult } from "@tanstack/react-query";

import balancerAdminService from "@/services/balancer-admin.service";
import type { AdminRegistration } from "@/types/balancer-admin.types";

/** One row per profile, the first node's entry winning: the node list is newest first, and the newest entry decides (Decision 9). */
function combine(results: UseQueryResult<AdminRegistration[]>[]) {
  const seen = new Set<number>();
  const rows = results.flatMap((result) => result.data ?? []).filter((row) => !seen.has(row.id) && seen.add(row.id));
  return {
    data: results.some((result) => result.data) ? rows : undefined,
    /** Whether every node has answered: until then `data` is a part of the pool that looks like all of it. */
    isComplete: results.length > 0 && results.every((result) => result.data),
    isLoading: results.some((result) => result.isLoading),
    isError: results.some((result) => result.isError),
    /** A node with nothing to show comes before one whose refetch failed over the entries it already has. */
    error: (results.find((result) => result.error && !result.data) ?? results.find((result) => result.error))?.error ?? null,
    refetch: () => results.forEach((result) => void result.refetch())
  };
}

/**
 * The entries of every registration node feeding a formation, as one list. `queryKey` names each node's cache entry, so
 * a write that patches a node's entries patches this list.
 */
export function usePoolRegistrations({
  tournamentId,
  nodeIds,
  includeDeleted,
  queryKey
}: Readonly<{
  tournamentId: number | null;
  nodeIds: readonly number[];
  includeDeleted: boolean;
  queryKey: (nodeId: number) => readonly unknown[];
}>) {
  return useQueries({
    queries: nodeIds.map((nodeId) => ({
      queryKey: queryKey(nodeId),
      queryFn: () =>
        balancerAdminService.listRegistrations(tournamentId as number, nodeId, { include_deleted: includeDeleted }),
      enabled: tournamentId !== null,
      refetchOnWindowFocus: false,
      // The screen shows one failure for the whole list; the other nodes' would each toast.
      meta: { suppressErrorToast: true }
    })),
    combine
  });
}
