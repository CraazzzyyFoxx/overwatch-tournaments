import dynamic from "next/dynamic";
import type { ComponentType } from "react";

const SETUPS: Readonly<Record<string, ComponentType>> = {
  overwatch: dynamic(() => import("../overwatch/cast-setup"))
};

/** What a game needs on the streaming computer, as a step of the OBS setup; `null` for a game that needs nothing. Z7: the only importer of these entrypoints. */
export const castSetup = (code: string): ComponentType | null => (Object.hasOwn(SETUPS, code) ? SETUPS[code] : null);
