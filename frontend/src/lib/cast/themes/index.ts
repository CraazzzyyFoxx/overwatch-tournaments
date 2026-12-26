import type { CastScene, CastSceneKey, CastThemeKey } from "@/types/cast.types";

import { ARENA } from "./arena";
import { POSTER } from "./poster";
import { SUNSET } from "./sunset";

/** In the order they are offered. */
export const CAST_THEME_KEYS = ["sunset", "poster", "arena"] as const satisfies readonly CastThemeKey[];

/** A theme's scenes. They are never edited: a style that changes one keeps a copy of its own. */
export const THEME_SCENES: Record<CastThemeKey, Record<CastSceneKey, CastScene>> = {
  sunset: SUNSET,
  poster: POSTER,
  arena: ARENA
};
