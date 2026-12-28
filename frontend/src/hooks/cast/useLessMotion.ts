"use client";

import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";

/**
 * Whether whoever looks at this page asks for less motion. OBS draws it for the
 * viewers: a streamer who turned the animations of his Windows off has not
 * asked for a broadcast that stands still.
 */
export function useLessMotion(): boolean {
  const reduced = usePrefersReducedMotion();
  return reduced && !window.obsstudio;
}
