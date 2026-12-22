import { lazy } from "react";

import type { DisciplineUI, RankSlot } from "../types";

/** Marvel Rivals' rank renderer: the shared view, a line per Marvel Rivals UID. */
const marvelRivals: DisciplineUI<RankSlot> = {
  code: "marvel_rivals",
  slots: { rankHistory: lazy(() => import("@/components/rank/RankHistoryView")) }
};

export default marvelRivals;
