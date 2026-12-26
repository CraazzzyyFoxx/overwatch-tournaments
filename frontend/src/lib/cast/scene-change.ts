/** How long a transition stays shut over a scene that is still loading. Past it the viewers see what there is. */
export const HOLD_MS = 2500;

export interface SceneChange {
  startedAt: number;
  /** When the new scene could be drawn; `null` while it cannot. */
  readyAt: number | null;
}

/**
 * Milliseconds into the transition. It runs to the moment the scenes change
 * places, stands there until the new one is ready, and then runs on.
 */
export function transitionTime({ startedAt, readyAt }: SceneChange, change: number, now: number): number {
  const shut = startedAt + change;
  if (now <= shut) return now - startedAt;
  const opens = Math.min(Math.max(readyAt ?? Infinity, shut), shut + HOLD_MS);
  return change + Math.max(0, now - opens);
}

/** What was on when the last broadcast ended is not what the next one starts with. */
const OLD_SCENE_MS = 6 * 60 * 60_000;

/** Whether the scene last asked for belongs to a broadcast that is over. */
export const isOldScene = ({ scene_at, server_time }: { scene_at: string | null; server_time: string }): boolean =>
  scene_at !== null && Date.parse(server_time) - Date.parse(scene_at) > OLD_SCENE_MS;
