import { useState } from "react";

import type { ReceivedCastState } from "./useCastState";

/**
 * The broadcast as a scene about one match shows it: when the caster ends the
 * match, the last one stays, with its marks and sides, until another goes on
 * air or the tournament changes. A blank picture on air is never wanted.
 * A page opened with nothing on air has nothing to hold.
 */
export function useHeldMatch(state: ReceivedCastState): ReceivedCastState {
  const [last, setLast] = useState<ReceivedCastState | null>(null);
  if (state.encounter_id !== null) {
    if (state !== last) setLast(state);
    return state;
  }
  if (last === null) return state;
  if (last.tournament_id !== state.tournament_id) {
    setLast(null);
    return state;
  }
  return { ...state, encounter_id: last.encounter_id, marks: last.marks, swapped: last.swapped };
}
