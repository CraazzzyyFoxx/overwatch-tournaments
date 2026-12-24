import type { WorkspaceAxis } from "@/lib/site/discipline-scope";

/** Metadata of the installed games for one workspace axis. `all` and a concrete id are different entries. */
export const disciplineQueryKeys = {
  list: (axis: WorkspaceAxis) => ["disciplines", axis] as const,
  /** Every game's metadata on one axis: a prefix of `metadata`. */
  metadataAll: (axis: WorkspaceAxis) => ["discipline-metadata", axis] as const,
  metadata: (axis: WorkspaceAxis, code: string) => ["discipline-metadata", axis, code] as const,
};
