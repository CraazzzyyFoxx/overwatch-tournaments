import type { MatchWithStats } from "@/types/encounter.types";

import type { CastMapPlayers } from "../types";

type CastMapReader = (match: MatchWithStats) => CastMapPlayers | null;

const MODULES: Readonly<Record<string, () => Promise<{ default: CastMapReader }>>> = {
  overwatch: () => import("../overwatch/cast")
};

/** How a game's log is told on a broadcast; `null` for a game without such a module. Z7: the only importer of these entrypoints. */
export async function loadCastMap(code: string): Promise<CastMapReader | null> {
  return Object.hasOwn(MODULES, code) ? (await MODULES[code]()).default : null;
}
