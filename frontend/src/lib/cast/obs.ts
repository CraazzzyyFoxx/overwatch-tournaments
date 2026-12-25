import { CAST_SCENE_KEYS, castSceneOfObsName } from "@/lib/cast/scenes";
import { backgroundInterval } from "@/lib/realtime/background-interval";
import type { CastObsReport, CastSceneKey } from "@/types/cast.types";

interface ObsStatus {
  streaming: boolean;
  replaybuffer?: boolean;
}

/** The part of obs-browser's page API the scenes use (github.com/obsproject/obs-browser, "JS Bindings"). */
export interface ObsStudio {
  readonly pluginVersion: string;
  getControlLevel(callback: (level: number) => void): void;
  /** From `OBS_LEVEL.readObs`. */
  getStatus(callback: (status: ObsStatus) => void): void;
  /** From `OBS_LEVEL.readUser`, like the two after it. */
  getCurrentScene(callback: (scene: { name: string }) => void): void;
  getScenes(callback: (names: string[]) => void): void;
  /** The name of the transition chosen in OBS. */
  getCurrentTransition(callback: (name: string) => void): void;
  /** From `OBS_LEVEL.basic`. Nothing happens while the replay buffer is off. */
  saveReplayBuffer(): void;
  /** From `OBS_LEVEL.advanced`. */
  setCurrentScene(name: string): void;
}

declare global {
  interface Window {
    /** Only in an OBS browser source or dock. */
    obsstudio?: ObsStudio;
  }
}

/** Page permissions as the source's properties set them. A call above the level never answers. */
export const OBS_LEVEL = { readObs: 1, readUser: 2, basic: 3, advanced: 4 } as const;

/** The caster panel's "OBS is there" lives 60 seconds; three reports fit in. */
const REPORT_MS = 20_000;
const CHANGES = ["obsSceneChanged", "obsSceneListChanged", "obsStreamingStarted", "obsStreamingStopped"];

const level = (obs: ObsStudio) => new Promise<number>((resolve) => obs.getControlLevel(resolve));
const scenes = (obs: ObsStudio) => new Promise<string[]>((resolve) => obs.getScenes(resolve));
/** `null` after a second: OBS does not answer this one while it has no scene on, as between two collections. */
const currentScene = (obs: ObsStudio) =>
  new Promise<string | null>((resolve) => {
    obs.getCurrentScene((scene) => resolve(scene.name));
    setTimeout(resolve, 1000, null);
  });

export async function readObs(obs: ObsStudio): Promise<CastObsReport> {
  const granted = await level(obs);
  const [status, names, current] = await Promise.all([
    granted >= OBS_LEVEL.readObs
      ? new Promise<ObsStatus>((resolve) => obs.getStatus(resolve))
      : ({ streaming: false } satisfies ObsStatus as ObsStatus),
    granted >= OBS_LEVEL.readUser ? scenes(obs) : [],
    granted >= OBS_LEVEL.readUser ? currentScene(obs) : null
  ]);
  const known = new Set(names.map(castSceneOfObsName));
  return {
    scene: current === null ? null : castSceneOfObsName(current),
    scenes: CAST_SCENE_KEYS.filter((key) => known.has(key)),
    streaming: status.streaming,
    replay: status.replaybuffer ?? false,
    level: granted
  };
}

/** Names the lock of a switch and the time of the last one, both shared by all scene pages of one OBS. */
const SWITCH = "owt-cast-switch";

/**
 * Puts one of our scenes on, under the name the collection gave it. Every open
 * scene page is asked to at once, so they take turns and only the first one
 * does: since 32.1 OBS ends a running transition when it is told to switch
 * again, to the same scene too. `at` is when the panel asked, and not the
 * number of the command: the last one is kept for good, and a database restored
 * from a backup counts from an older number. Without the permission, or without
 * that scene, nothing happens.
 */
export async function switchObsScene(obs: ObsStudio, key: CastSceneKey, at: number): Promise<void> {
  if ((await level(obs)) < OBS_LEVEL.advanced) return;
  await navigator.locks.request(SWITCH, async () => {
    // A page with a slow connection would take the caster back to a scene he already left.
    if (at <= Number(localStorage.getItem(SWITCH))) return;
    const [names, current] = await Promise.all([scenes(obs), currentScene(obs)]);
    // Not before the answers: a page closed while it waited for them leaves the request to the next one.
    localStorage.setItem(SWITCH, String(at));
    const name = names.find((candidate) => castSceneOfObsName(candidate) === key);
    if (name === undefined || name === current) return;
    obs.setCurrentScene(name);
    // Answered after the switch, so the page next in line finds the new scene.
    await currentScene(obs);
  });
}

/** Tells the name of the transition chosen in OBS, now and on every change, until stopped. Never without the permission. */
export function watchObsTransition(obs: ObsStudio, tell: (name: string) => void): () => void {
  const ask = async () => {
    if ((await level(obs)) >= OBS_LEVEL.readUser) obs.getCurrentTransition(tell);
  };
  void ask();
  window.addEventListener("obsTransitionChanged", ask);
  return () => window.removeEventListener("obsTransitionChanged", ask);
}

/** This page is the one of its OBS that holds the lock of `reportObs`. */
let reporting = false;

/** Has OBS save its replay buffer. Every open scene page asks; only the reporting one does, or there would be a file from each. */
export function saveObsReplay(obs: ObsStudio): void {
  if (reporting) obs.saveReplayBuffer();
}

/**
 * Tells the panel what this OBS shows, every 20 seconds and at once on a
 * change, until stopped. All scene pages of one OBS share a browser
 * profile, so a lock leaves the reporting to one of them; when that one closes,
 * the next takes over.
 */
export function reportObs(
  obs: ObsStudio,
  workspaceId: number,
  send: (report: CastObsReport) => Promise<void>
): () => void {
  const stop = new AbortController();
  const report = async () => {
    try {
      await send(await readObs(obs));
    } catch {
      // The next report is seconds away, and there is nobody here to tell.
    }
  };
  const hold = () =>
    new Promise<void>((release) => {
      reporting = true;
      void report();
      const stopInterval = backgroundInterval(REPORT_MS, () => void report());
      for (const event of CHANGES) window.addEventListener(event, report);
      stop.signal.addEventListener("abort", () => {
        reporting = false;
        stopInterval();
        for (const event of CHANGES) window.removeEventListener(event, report);
        release();
      });
    });
  navigator.locks.request(`owt-cast-obs-${workspaceId}`, { signal: stop.signal }, hold).catch(() => {
    // Stopped while another page was still reporting.
  });
  return () => stop.abort();
}
