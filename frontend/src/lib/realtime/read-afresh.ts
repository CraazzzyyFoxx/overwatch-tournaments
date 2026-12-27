import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";

import { backgroundInterval, pageInterval } from "@/lib/realtime/background-interval";

const WINDOW_MS = 1_000;

/** When each key was last read afresh, and whether one more read of it is already due. */
const recent = new WeakMap<QueryClient, Map<string, { at: number; due: boolean }>>();

/**
 * Reads the active queries under a key again, with a request that starts now.
 * `invalidateQueries` alone joins the first read of a query that has no data
 * yet, and that read may have left the server before the change it is asked for.
 *
 * Asked again within a second, it reads once more when that second is over: a
 * burst of events is two reads, not one per event times every OBS source.
 */
export async function readAfresh(queryClient: QueryClient, queryKey: QueryKey): Promise<void> {
  const reads = recent.get(queryClient) ?? new Map<string, { at: number; due: boolean }>();
  recent.set(queryClient, reads);
  const hash = hashKey(queryKey);
  const last = reads.get(hash);
  const wait = last ? last.at + WINDOW_MS - performance.now() : 0;
  if (last && wait > 0) {
    if (last.due) return;
    last.due = true;
    // A hidden OBS source gets its own timers once a minute.
    const stop = (document.hidden ? backgroundInterval : pageInterval)(wait, () => {
      stop();
      // Fired late, after a newer read: that one has already covered this.
      if (reads.get(hash) !== last) return;
      reads.delete(hash);
      void readAfresh(queryClient, queryKey);
    });
    return;
  }
  reads.set(hash, { at: performance.now(), due: false });

  await queryClient.cancelQueries({
    queryKey,
    type: "active",
    predicate: (query) => query.state.data === undefined
  });
  await queryClient.invalidateQueries({ queryKey });
}
