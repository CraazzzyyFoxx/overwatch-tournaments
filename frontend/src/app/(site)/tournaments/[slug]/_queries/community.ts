import { queryOptions, skipToken } from "@tanstack/react-query";

import { workspaceQueryKeys } from "@/lib/workspace/query-keys";
import type { WorkspaceListItem } from "@/types/workspace.types";

/** What the tournament's header says of its community. */
export type TournamentCommunity = Pick<
  WorkspaceListItem,
  "id" | "name" | "slug" | "icon_url" | "is_hidden"
>;

/** Filled by the layout's boundary and never fetched: a hidden community is not in the public directory. */
export function tournamentCommunityQueryOptions(workspaceId: number) {
  return queryOptions<TournamentCommunity>({
    queryKey: workspaceQueryKeys.publicRow(workspaceId),
    queryFn: skipToken
  });
}
