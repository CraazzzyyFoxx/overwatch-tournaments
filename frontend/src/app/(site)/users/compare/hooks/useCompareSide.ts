"use client";

import { useQuery } from "@tanstack/react-query";

import { useRoleName } from "@/hooks/useRoleName";
import { canonicalDisplay, getPlayerImage, primaryRoleOf } from "@/lib/player";
import { findRole, type RoleOntology } from "@/lib/roster/ontology";
import type { StatsScope } from "@/lib/site/stats-scope";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import { userQueryKeys } from "@/lib/users/query-keys";
import userService from "@/services/user.service";
import type { UserProfile, UserRole } from "@/types/user.types";

export interface CompareSide {
  /** `undefined`: the average player. */
  userId: number | undefined;
  /** Without the tag; `undefined` until the comparison names the player. */
  name: string | undefined;
  nameLoading: boolean;
  avatar: string | undefined;
  /** The role they play most in the game, and its name. */
  role: UserRole | null;
  roleName: string | null;
  profile: UserProfile | undefined;
  discipline: string | null;
}

/** One player as the board draws them. `battleTag` comes from the comparison: the page's link carries ids only. */
export function useCompareSide({
  userId,
  battleTag,
  nameLoading,
  discipline,
  scope,
  axis,
  ontology
}: {
  userId: number | undefined;
  battleTag: string | undefined;
  nameLoading: boolean;
  discipline: string | null;
  scope: StatsScope;
  axis: WorkspaceAxis | undefined;
  ontology: RoleOntology | null | undefined;
}): CompareSide {
  const nameOf = useRoleName();
  const { data: profile } = useQuery({
    queryKey: userQueryKeys.profile(userId, axis ?? scope, discipline ?? ""),
    queryFn: () => userService.getUserProfile(userId!, discipline, scope),
    enabled: userId !== undefined && discipline !== null,
    staleTime: 60_000
  });
  const { data: user } = useQuery({
    queryKey: userQueryKeys.identity(battleTag),
    queryFn: () => userService.getUserByName(battleTag!),
    enabled: battleTag !== undefined,
    staleTime: 60_000
  });

  const role = profile ? primaryRoleOf(profile) : null;
  const node = role?.role && ontology ? findRole(ontology, role.role) : null;
  return {
    userId,
    name: battleTag === undefined ? undefined : canonicalDisplay(battleTag).name,
    nameLoading,
    avatar: profile && user ? getPlayerImage(profile, user) : undefined,
    role,
    roleName: node ? nameOf(node) : (role?.role?.role ?? null),
    profile,
    discipline
  };
}
