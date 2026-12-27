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
/** Below this a sidebar row clips its own controls (measured at 200px: 4px over). */
export const SIDEBAR_MIN_PX = 260;
/** Below this the teams stop being readable; the pool and the right panel give way first. */
export const TEAMS_MIN_PX = 300;
const PLAYERS_DEFAULT_PX = 320;
const CARD_DEFAULT_PX = 360;

const POOL_WIDTH_KEY = "balancer-pool-width";
const PLAYERS_WIDTH_KEY = "balancer-players-width";
const PLAYERS_OPEN_KEY = "balancer-players-open";
const CARD_WIDTH_KEY = "balancer-card-width";

/** Storage full or unavailable: the layout just is not remembered. */
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // See `read`.
  }
}

/** A panel's own width in pixels; folded to its rail it has none to remember. */
function saveOpenWidth(key: string, panel: PanelImperativeHandle | null) {
  const width = panel?.getSize().inPixels ?? 0;
  if (width >= SIDEBAR_MIN_PX) write(key, String(Math.round(width)));
}

/**
 * Remembers the pool's width across visits, in pixels: the teams beside it narrow whenever a player's card opens, so a
 * remembered percentage would come back as another width. For the same reason `saveWidth` is for the separator's own
 * events, not the group's `onLayoutChanged`: that one reports the card opening and closing too. Applied after mount,
 * not as the panel's `defaultSize`: `localStorage` read during render disagrees with the server HTML, and React keeps
 * the server's stale `flex-basis` on the panels. `active` is whether the panels are mounted at all.
 */
export function usePersistedPoolWidth(active: boolean) {
  const panelRef = useRef<PanelImperativeHandle>(null);

  useEffect(() => {
    if (!active) return;
    const saved = Number(read(POOL_WIDTH_KEY));
    if (saved > 0) panelRef.current?.resize(saved);
  }, [active]);

  const saveWidth = useCallback(() => saveOpenWidth(POOL_WIDTH_KEY, panelRef.current), []);

  return { panelRef, saveWidth };
}

/**
 * The right panel: the workspace's players, folded to a rail until asked for, or the open player's card in their
 * place. The card brings its own width and gives the panel back as it found it, so reading about a player neither
 * opens the list nor loses it.
 */
export function useRightPanel(active: boolean, isCardOpen: boolean) {
  const panelRef = useRef<PanelImperativeHandle>(null);
  /** What the panel is given back at when the card closes: the list's width, or 0 for the rail. */
  const listWidth = useRef(0);

  const savedListWidth = () => Number(read(PLAYERS_WIDTH_KEY)) || PLAYERS_DEFAULT_PX;

  useEffect(() => {
    if (!active || read(PLAYERS_OPEN_KEY) !== "1") return;
    listWidth.current = savedListWidth();
    panelRef.current?.resize(listWidth.current);
  }, [active]);

  useEffect(() => {
    if (!active || !isCardOpen) return;
    panelRef.current?.resize(Number(read(CARD_WIDTH_KEY)) || CARD_DEFAULT_PX);
    return () => {
      // Read now, not captured: gone if the window has just become too narrow for the panels.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const panel = panelRef.current;
      if (listWidth.current > 0) panel?.resize(listWidth.current);
      else panel?.collapse();
    };
  }, [active, isCardOpen]);

  const setList = useCallback((width: number) => {
    listWidth.current = width;
    write(PLAYERS_OPEN_KEY, width > 0 ? "1" : "0");
  }, []);

  /** For the separator's own events. */
  const saveWidth = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    saveOpenWidth(isCardOpen ? CARD_WIDTH_KEY : PLAYERS_WIDTH_KEY, panel);
    if (!isCardOpen) setList(panel.isCollapsed() ? 0 : panel.getSize().inPixels);
  }, [isCardOpen, setList]);

  const toggleList = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    setList(panel.isCollapsed() ? savedListWidth() : 0);
    if (listWidth.current > 0) panel.resize(listWidth.current);
    else panel.collapse();
  }, [setList]);

  /** The card is being left for the list, wherever the panel stood before. */
  const askForList = useCallback(() => setList(listWidth.current || savedListWidth()), [setList]);

  return { panelRef, saveWidth, toggleList, askForList };
}
