import dynamic from "next/dynamic";
import type { ComponentType } from "react";

import type { LobbyCodeProps } from "../types";

const CODES: Readonly<Record<string, ComponentType<LobbyCodeProps>>> = {
  overwatch: dynamic(() => import("../overwatch/lobby-code"))
};

/** The settings to paste into the game's lobby, as a card of the match room; `null` for a game that takes none. Z7: the only importer of these entrypoints. */
export const lobbyCodeCard = (code: string): ComponentType<LobbyCodeProps> | null =>
  Object.hasOwn(CODES, code) ? CODES[code] : null;
