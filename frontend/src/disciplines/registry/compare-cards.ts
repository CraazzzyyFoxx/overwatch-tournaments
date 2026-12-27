import { COMPARE_CARDS } from "../overwatch/compare-cards";
import type { CompareCardLayout } from "../types";

const LAYOUTS: Readonly<Record<string, CompareCardLayout>> = { overwatch: COMPARE_CARDS };

/** How a game sorts a character's stats into cards; empty for a game that does not. Z7: the only importer of these entrypoints. */
export const compareCardLayout = (code: string | null): CompareCardLayout =>
  code !== null && Object.hasOwn(LAYOUTS, code) ? LAYOUTS[code] : [];
