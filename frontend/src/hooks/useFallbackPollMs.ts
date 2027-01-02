"use client";

import { useRealtimeStore } from "@/stores/realtime.store";

const CONNECTED_MS = 120_000;
const DISCONNECTED_MS = 30_000;

/**
 * How often to poll a live read that realtime events keep fresh. Every viewer runs the poll, anonymous spectators
 * included: while the socket is up it only repairs a pub/sub frame lost without a disconnect, so it is slow; while the
 * socket is down it is the only feed.
 */
export function useFallbackPollMs(): number {
  return useRealtimeStore((state) => state.connectionState === "connected") ? CONNECTED_MS : DISCONNECTED_MS;
}
