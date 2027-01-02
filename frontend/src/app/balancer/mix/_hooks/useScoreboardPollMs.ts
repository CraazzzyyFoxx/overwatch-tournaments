"use client";

import { useRealtimeStore } from "@/stores/realtime.store";

/**
 * How often a scoreboard nothing tells of a change is read again, while its tab is visible. Slow: it adds up every
 * mix the community ever played.
 */
export const SCOREBOARD_POLL_MS = 120_000;

/** The community's mix edits. The gateway opens it to members only. */
export const pickupMixTopic = (workspaceId: number) => `workspace:${workspaceId}:pickup_mix`;

/**
 * `refetchInterval` of the scoreboard on a page subscribed to `pickupMixTopic`: off while its events arrive, the slow
 * poll for whoever the gateway refused (a guest, a non-member) and while there is no connection.
 */
export function useScoreboardPollMs(workspaceId: number): number | false {
  const live = useRealtimeStore(
    (state) => state.connectionState === "connected" && state.topicErrors[pickupMixTopic(workspaceId)] === undefined
  );
  return live ? false : SCOREBOARD_POLL_MS;
}
