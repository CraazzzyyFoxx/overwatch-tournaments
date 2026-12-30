"use client";

import { useQueries } from "@tanstack/react-query";

import { userIdChunks } from "@/components/balancer/registrations/_hooks/useCareerSignals";
import { userQueryKeys } from "@/lib/users/query-keys";
import userService from "@/services/user.service";
import type { SubRolesByRole, UserSubRolesResponse } from "@/types/user.types";

// Module-level so TanStack memoizes the combined map: callers derive memos from it.
const combine = (results: { data?: UserSubRolesResponse }[]): ReadonlyMap<number, SubRolesByRole> =>
  new Map(results.flatMap((result) => result.data?.users ?? []).map((user) => [user.user_id, user.sub_roles]));

/**
 * The sub-role each player plays, per role: an organizer's recent word, else what their hero time says. A decoration:
 * while it loads, or when the read fails, the map is empty and the screen stays as it is without it.
 */
export function usePlayerSubRoles(
  userIds: readonly number[],
  discipline: string
): ReadonlyMap<number, SubRolesByRole> {
  return useQueries({
    queries: userIdChunks(userIds).map((ids) => ({
      queryKey: userQueryKeys.subRoles(discipline, ids),
      queryFn: () => userService.getSubRoles(ids, discipline),
      staleTime: 60 * 60_000,
      retry: false,
      meta: { suppressErrorToast: true }
    })),
    combine
  });
}
