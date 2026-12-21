import { lazy } from "react";

import type { DisciplineUI, PregameSlot } from "../types";

/** Marvel Rivals' pre-game room renderers: hero bans and locks per team. */
const marvelRivals: DisciplineUI<PregameSlot> = {
  code: "marvel_rivals",
  slots: { pregameCharacterBans: lazy(() => import("@/components/pick-ban/CharacterBansBoard")) }
};

export default marvelRivals;
