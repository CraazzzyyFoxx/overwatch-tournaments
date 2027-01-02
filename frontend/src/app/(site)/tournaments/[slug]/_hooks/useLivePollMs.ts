"use client";

import { useFallbackPollMs } from "@/hooks/useFallbackPollMs";
import type { TournamentStatus } from "@/types/tournament.types";

/**
 * The `refetchInterval` of the bracket's reads (encounters, standings, flow, personal tables and rounds): only while
 * the tournament is live, and only behind the shell's invalidation subscription, which refetches them on every result.
 */
export function useLivePollMs(status: TournamentStatus): number | false {
  const pollMs = useFallbackPollMs();
  return status === "live" ? pollMs : false;
}
