"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { castSourceOf } from "@/hooks/cast/useCastData";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { backgroundInterval } from "@/lib/realtime/background-interval";
import type { CastSceneKey, CastState, CastUpdate } from "@/types/cast.types";

import type { Step } from "./steps";

/** How long the caster has to say no. */
const DELAY_MS = 5_000;
/** Viewers read these; the autopilot does not take them off sooner. */
const MIN_ON_SCREEN_MS: Partial<Record<CastSceneKey, number>> = { result: 20_000, rosters: 12_000 };
const TICK_MS = 250;

/** The caster's choice, kept on his device. */
export interface AutopilotChoice {
  on: boolean;
  turn: (on: boolean) => void;
}

/** Every other change tells the players something or picks a match: those are the caster's. */
const onlyChangesScene = (update: CastUpdate) =>
  Boolean(update.scene) && Object.keys(update).every((field) => field === "scene" || field === "seen_encounter_id");

/** When the scene asked for last has been on screen long enough, by this computer's clock. */
function shownUntil(state: ReceivedCastState): number {
  if (state.scene === null || state.scene_at === null) return 0;
  const { clockOffset = 0 } = castSourceOf(state);
  return Date.parse(state.scene_at) + clockOffset + (MIN_ON_SCREEN_MS[state.scene] ?? 0);
}

/**
 * Presses the button of a step that only changes the scene. `left` is the
 * seconds until then, `null` when it will not press. `hold` leaves this step to
 * the caster; its own press does the same, so one that failed is not repeated.
 * So does another scene asked for meanwhile, here or in another panel.
 */
export function useAutopilot({
  on,
  action,
  state,
  press
}: {
  on: boolean;
  action: Step["action"];
  state: ReceivedCastState;
  press: () => void;
}): { left: number | null; hold: () => void } {
  const queryClient = useQueryClient();
  const step = on && action && onlyChangesScene(action.update) ? JSON.stringify(action) : null;
  const [held, setHeld] = useState<string | null>(null);
  if (held !== null && held !== step) setHeld(null);
  const [last, setLast] = useState({ step, command: state.scene_command });
  if (last.step !== step || last.command !== state.scene_command) {
    setLast({ step, command: state.scene_command });
    if (last.step === step) setHeld(step);
  }
  const [left, setLeft] = useState<number | null>(null);
  const counting = step !== null && step !== held && action?.update.scene !== state.scene;
  const hold = () => setHeld(step);

  /** Whether the wait for `awaited` is over. */
  const tick = useEffectEvent((since: number, awaited: string) => {
    // The timer may fire before the effect that stops it, when the button is already another step's.
    if (!counting || step !== awaited) return true;
    const ms = Math.max(since + DELAY_MS, shownUntil(state)) - Date.now();
    if (ms > 0) {
      setLeft(Math.ceil(ms / 1000));
      return false;
    }
    // The caster has pressed something this very moment: its answer, not drawn yet, says whether this step is the next one.
    const latest = queryClient.getQueryData<CastState>(castQueryKeys.state(state.workspace_id)) ?? state;
    const pressing = queryClient.isMutating({ mutationKey: castQueryKeys.update(state.workspace_id) }) > 0;
    if (pressing || latest.scene_command !== state.scene_command) return false;
    hold();
    press();
    return true;
  });

  // Only the step itself restarts the count: a refetch brings the same one in a new object.
  useEffect(() => {
    if (!counting) return;
    const since = Date.now();
    queueMicrotask(() => tick(since, step));
    // The panel lies behind other tabs, where the page's own timers fire once a minute.
    const stop = backgroundInterval(TICK_MS, () => {
      if (tick(since, step)) stop();
    });
    return stop;
  }, [counting, step]);

  return { left: counting ? left : null, hold };
}
