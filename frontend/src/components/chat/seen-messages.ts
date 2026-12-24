"use client";

import { useSyncExternalStore } from "react";

const storageKey = (topic: string) => `aqt:chat-seen:${topic}`;

const subscribe = (onChange: () => void) => {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
};

function readSeenId(topic: string): number {
  try {
    return Number(localStorage.getItem(storageKey(topic))) || 0;
  } catch {
    return 0; // storage is blocked: everything counts as new, the room still works
  }
}

/**
 * The newest message of a room this browser has had on screen, 0 for none.
 * Read from storage rather than copied into state, so coming back to a room
 * never flashes what was read as new, and a second tab agrees with the first.
 */
export function useSeenMessageId(topic: string): number {
  return useSyncExternalStore(
    subscribe,
    () => readSeenId(topic),
    () => 0
  );
}

/** Only moves forward: a tab behind on messages must not bring back what another one has read. */
export function markMessagesSeen(topic: string, newestId: number) {
  if (newestId <= readSeenId(topic)) return;
  try {
    localStorage.setItem(storageKey(topic), String(newestId));
  } catch {
    return;
  }
  // The browser tells the other tabs; this one has to be told.
  window.dispatchEvent(new Event("storage"));
}
