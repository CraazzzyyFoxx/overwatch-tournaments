let last = Date.now();

/**
 * An id no layer has ever had, a deleted or an undone one included: an upload
 * that began for such a layer must not find another in its place. Counting on
 * from the clock keeps clear of the ids that earlier sessions stored, too.
 */
export function newLayerId(base: string): string {
  last += 1;
  return `${base}-${last.toString(36)}`;
}
