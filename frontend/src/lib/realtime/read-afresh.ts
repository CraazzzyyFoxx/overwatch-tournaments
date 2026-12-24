import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Reads the active queries under a key again, with a request that starts now.
 * `invalidateQueries` alone joins the first read of a query that has no data
 * yet, and that read may have left the server before the change it is asked for.
 */
export async function readAfresh(queryClient: QueryClient, queryKey: QueryKey): Promise<void> {
  await queryClient.cancelQueries({
    queryKey,
    type: "active",
    predicate: (query) => query.state.data === undefined
  });
  await queryClient.invalidateQueries({ queryKey });
}
