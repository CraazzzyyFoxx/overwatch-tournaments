"use client";

import { useState } from "react";
import { useQueries } from "@tanstack/react-query";

import { userIdChunks } from "@/components/balancer/registrations/_hooks/useCareerSignals";
import { userQueryKeys } from "@/lib/users/query-keys";
import userService from "@/services/user.service";
import type { SubRolesByRole, UserSubRolesResponse } from "@/types/user.types";

// Module-level so TanStack memoizes the combined map: callers derive memos from it.
const combine = (results: { data?: UserSubRolesResponse; isPending: boolean }[]) => ({
  byUser: new Map<number, SubRolesByRole>(
    results.flatMap((result) => result.data?.users ?? []).map((user) => [user.user_id, user.sub_roles])
  ),
  pending: results.some((result) => result.isPending)
});

/**
 * The sub-role each player plays, per role: an organizer's recent word, else what their hero time says. A decoration:
 * while it first loads, or when the read fails, the map is empty and the screen stays as it is without it. When the
 * list changes (a player joins the pool), the labels already known for that game stay until the new read settles.
 */
export function usePlayerSubRoles(
  userIds: readonly number[],
  discipline: string
): ReadonlyMap<number, SubRolesByRole> {
  const { byUser, pending } = useQueries({
    queries: userIdChunks(userIds).map((ids) => ({
      queryKey: userQueryKeys.subRoles(discipline, ids),
      queryFn: () => userService.getSubRoles(ids, discipline),
      // Short: nothing tells an open page that a community, whose games the label may rest on, was hidden.
      staleTime: 5 * 60_000,
      retry: false,
      meta: { suppressErrorToast: true }
    })),
    combine
  });
  // `placeholderData` cannot do this: `useQueries` never hands it the previous data.
  const [settled, setSettled] = useState({ discipline, byUser });
  if (!pending && (settled.byUser !== byUser || settled.discipline !== discipline)) setSettled({ discipline, byUser });
  return pending && settled.discipline === discipline && settled.byUser.size > 0 ? settled.byUser : byUser;
}
