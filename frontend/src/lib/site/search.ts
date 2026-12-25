import type { WorkspaceAxis } from "@/lib/site/discipline-scope";

/**
 * localStorage: the rows opened from the site search. A hidden tournament may be among them, so signing out clears it.
 * Named after what it kept at first, players, so that nobody lost theirs.
 */
export const SEARCH_HISTORY_KEY = "player-search-history";

export const searchQueryKeys = {
  /** What the search found on the whole site or in one community. The palette reads the text back: it stays last. */
  site: (scope: WorkspaceAxis, query: string) => ["search", scope, query] as const
};
