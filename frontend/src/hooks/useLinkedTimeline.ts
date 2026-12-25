"use client";

import { useSearchParams } from "next/navigation";

/**
 * The round `?tab=timeline&round=2` links to on a match page, 0 for the whole map; `null` when the address links to no
 * timeline. A starting point only: a view opens there and does not keep the address in step.
 */
export function useLinkedTimeline(): number | null {
  const params = useSearchParams();
  return params?.get("tab") === "timeline" ? Number(params.get("round")) : null;
}
