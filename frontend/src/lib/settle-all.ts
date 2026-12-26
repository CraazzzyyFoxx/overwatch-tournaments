/**
 * `Promise.all` for writes: fails with the first refusal, but only once every one of them has its answer. Otherwise the
 * refetch after a refusal runs before the others are written, and the screen keeps their old values.
 */
export async function settleAll<T>(writes: Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(writes);
  return Promise.all(writes);
}
