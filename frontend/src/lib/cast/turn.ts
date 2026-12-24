import { isSessionActive, stepDeadlineMs, stepSubmissions } from "@/components/pick-ban/pick-ban-model";
import type { CastSide } from "@/types/cast.types";
import type { PickBanKind, PickBanResolvedStep, PickBanState } from "@/types/tournament.types";

type SeatIds = Record<CastSide, number | null>;
const SIDES = ["a", "b"] as const satisfies readonly CastSide[];

/** The step on the clock; `sides` holds both in a blind step until one locks. */
export interface CastStep {
  kind: PickBanKind;
  action: PickBanResolvedStep["action"];
  sides: CastSide[];
  /** By the server's clock. */
  deadlineMs: number | null;
}

/** Whose pick or ban it is; `null` while nobody is choosing. */
export function castStep(
  states: Record<PickBanKind, PickBanState | null>,
  seats: SeatIds
): CastStep | null {
  for (const kind of ["map", "hero"] as const) {
    const state = states[kind];
    if (!state?.current_step || state.is_complete || !isSessionActive(state.session)) continue;
    const sides = SIDES.filter((side) => seats[side] !== null && state.acting_team_ids.includes(seats[side]));
    if (sides.length > 0) {
      return { kind, action: state.current_step.action, sides, deadlineMs: stepDeadlineMs(state) };
    }
  }
  return null;
}

/**
 * What one side chose last for the map in play: a hero, or before the hero
 * round a map. Drafts of a blind step stay secret until it is revealed.
 */
export function lastCastChoice(
  states: Record<PickBanKind, PickBanState | null>,
  seatId: number | null,
  position: number
): { kind: PickBanKind; itemId: number; action: PickBanResolvedStep["action"] } | null {
  if (seatId === null) return null;
  for (const kind of ["hero", "map"] as const) {
    const state = states[kind];
    if (!state) continue;
    const step = state.sequence.findLast((candidate) => choice(state, candidate, seatId, position) !== undefined);
    if (step) return { kind, itemId: choice(state, step, seatId, position)!, action: step.action };
  }
  return null;
}

function choice(state: PickBanState, step: PickBanResolvedStep, seatId: number, position: number): number | undefined {
  if (step.action === "side_pick" || (step.round !== null && step.round !== position)) return undefined;
  return stepSubmissions(state.submissions, step.index)
    .find((submission) => submission.encounter_team_id === seatId && (!step.blind || submission.state === "revealed"))
    ?.items.at(-1)?.item_id;
}
