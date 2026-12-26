"use client";

import { useCallback, useEffect, useRef } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

import { useMediaQuery } from "@/hooks/useMediaQuery";

import type { BalancerOperationStepId } from "./operation-steps";

export const EXPORT_TO_TOURNAMENT_STEPS: readonly BalancerOperationStepId[] = [
  "validate",
  "save",
  "export",
  "refresh"
];

export const IMPORT_JSON_STEPS: readonly BalancerOperationStepId[] = ["read", "load"];

export function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * The pool, the teams and the player's card stand side by side from Tailwind's `lg` (1024px), the width the shell
 * stops scrolling at and the card docks at; narrower viewports stack the pool over the teams and open the card as a
 * sheet. Defaults to `true` (desktop-first) so the common case matches between server render and hydration.
 */
export function useIsWideBalancerLayout(): boolean {
  return useMediaQuery("(min-width: 1024px)", true);
}

/**
 * Panel sizes: `react-resizable-panels` reads a bare number as pixels, so the
 * fixed widths on this page are passed as numbers; proportional sizes are `"NN%"` strings.
 */
export const RAIL_WIDTH_PX = 56;
/** Below this a pool row clips its own controls (measured at 200px: 4px over). */
export const POOL_MIN_PX = 260;
export const POOL_DEFAULT_PX = 320;

const POOL_WIDTH_KEY = "balancer-pool-width";

/**
 * Remembers the pool's width across visits, in pixels: the group it is a share of narrows whenever a player's card
 * opens beside it, so a remembered percentage would come back as another width. For the same reason `saveWidth` is
 * for the separator's own events, not the group's `onLayoutChanged`: that one reports the card opening and closing
 * too, before the pixels have settled. Applied after mount, not as the panel's `defaultSize`: `localStorage` read
 * during render disagrees with the server HTML, and React keeps the server's stale `flex-basis` on the panels.
 * `active` is whether the panels are mounted at all.
 */
export function usePersistedPoolWidth(active: boolean) {
  const panelRef = useRef<PanelImperativeHandle>(null);

  useEffect(() => {
    if (!active) return;
    try {
      const saved = Number(window.localStorage.getItem(POOL_WIDTH_KEY));
      if (saved > 0) panelRef.current?.resize(saved);
    } catch {
      // No storage: the default width.
    }
  }, [active]);

  const saveWidth = useCallback(() => {
    const width = panelRef.current?.getSize().inPixels ?? 0;
    // Folded to its rail the pool has no width of its own to remember.
    if (width < POOL_MIN_PX) return;
    try {
      window.localStorage.setItem(POOL_WIDTH_KEY, String(Math.round(width)));
    } catch {
      // Storage full or unavailable: the width just is not remembered.
    }
  }, []);

  return { panelRef, saveWidth };
}
