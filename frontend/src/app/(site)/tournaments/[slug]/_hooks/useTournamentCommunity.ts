"use client";

import { useQuery } from "@tanstack/react-query";

import { useWorkspaceStore } from "@/stores/workspace.store";

import { tournamentCommunityQueryOptions, type TournamentCommunity } from "../_queries/community";

/**
 * Whose tournament it is. The store is empty on the server and at first paint, so until it answers this is the public
 * row the layout's boundary seeded; a hidden community has none and is named once the store knows it.
 */
export function useTournamentCommunity(
  workspaceId: number | undefined
): TournamentCommunity | undefined {
  const stored = useWorkspaceStore((state) =>
    state.workspaces.find((item) => item.id === workspaceId)
  );
  const seeded = useQuery(tournamentCommunityQueryOptions(workspaceId ?? 0)).data;
  return stored ?? seeded;
}
