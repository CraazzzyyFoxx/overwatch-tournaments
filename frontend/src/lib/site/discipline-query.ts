import { queryOptions } from "@tanstack/react-query";

import { disciplineQueryKeys } from "@/lib/site/discipline-query-keys";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import disciplineService from "@/services/discipline.service";

/** One game's metadata for an axis: `useDisciplineMetadata`'s read, and a route's server prefetch of it. */
export function disciplineMetadataQueryOptions(axis: WorkspaceAxis, code: string) {
  return queryOptions({
    queryKey: disciplineQueryKeys.metadata(axis, code),
    queryFn: ({ signal }) => disciplineService.metadata(axis, code, { signal })
  });
}
