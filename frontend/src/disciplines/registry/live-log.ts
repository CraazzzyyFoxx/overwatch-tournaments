import { mapChance } from "../overwatch/live-chance";
import WorkshopLogReader from "../overwatch/live-log";
import type { LiveLogReader } from "../types";

const READERS: Readonly<Record<string, new () => LiveLogReader>> = { overwatch: WorkshopLogReader };

/** Reads the log of a map while the game is still writing it; `null` for a game without such a log. Z7: the only importer of these entrypoints. */
export const liveLogReader = (code: string): LiveLogReader | null =>
  Object.hasOwn(READERS, code) ? new READERS[code]() : null;

const CHANCES: Readonly<Record<string, typeof mapChance>> = { overwatch: mapChance };

/** How likely a side is to win the map in play, by the kills of both; `null` for a game nobody has measured. */
export const liveMapChance = (code: string): typeof mapChance | null =>
  Object.hasOwn(CHANCES, code) ? CHANCES[code] : null;
