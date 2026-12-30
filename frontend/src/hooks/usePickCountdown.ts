"use client";

import { useSyncExternalStore } from "react";

import { remainingMs } from "@/lib/draft/logic";
import type { DraftPick } from "@/types/draft.types";

export interface PickCountdown {
  /** `null` until mounted (SSR renders no guessed time) or without a clock to read. */
  ms: number | null;
  /** The pick is past its main clock and burning its overtime grace. */
  overtime: boolean;
  /** `m:ss`, prefixed `+` in overtime; `null` whenever `ms` is. */
  text: string | null;
}

export function formatClock(ms: number, overtime: boolean): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${overtime ? "+" : ""}${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const TICK_MS = 250;
const readTick = () => Math.floor(Date.now() / TICK_MS) * TICK_MS;
const eachTick = (notify: () => void) => {
  const id = window.setInterval(notify, TICK_MS);
  return () => window.clearInterval(id);
};
const noTick = () => () => {};

/**
 * One ticking countdown for every surface that shows the pick clock (strip, island, pill, the mix's stage, the control
 * page), against the server's absolute deadline. The time is read at the render, never kept from an earlier tick: a
 * deadline set by a resume would else gain the whole pause for a moment. A pause shows what the server says is left.
 */
export function usePickCountdown(pick: DraftPick | null, paused: boolean): PickCountdown {
  const expiresAt = pick?.clock_expires_at ?? null;
  const now = useSyncExternalStore(!paused && expiresAt ? eachTick : noTick, readTick, () => null);

  const overtime = pick?.overtime_started_at != null;
  const ms = paused ? (pick?.clock_remaining_ms ?? null) : expiresAt && now != null ? remainingMs(expiresAt, now) : null;
  return { ms, overtime, text: ms == null ? null : formatClock(ms, overtime) };
}
