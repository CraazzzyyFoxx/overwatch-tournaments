import type { DraftBoard, DraftPick } from "@/types/draft.types";

import { roundNumbers, type TeamSlotCell, type TeamView } from "./room-model";

/** What a finished draft's teams are ordered by; a number is a round, in the order its picks were made. */
export type OutcomeSort = "order" | "avg" | number;

export interface OutcomeSeat extends TeamSlotCell {
  /** `null` for whoever was seated before the first pick, and for a seat nobody took. */
  pick: DraftPick | null;
}

export interface OutcomeRow {
  view: TeamView;
  /** The roster over the shape's slots. */
  byRole: OutcomeSeat[];
  /** Whoever was seated before the first pick, then one entry per round; `null` where the team picked nobody. */
  byRound: (OutcomeSeat | null)[];
}

/** A finished draft team by team: the same people laid over their slots and over the rounds that brought them. */
export function outcomeRows(
  board: DraftBoard,
  views: ReadonlyMap<number, TeamView>,
  sort: OutcomeSort
): OutcomeRow[] {
  const rounds = roundNumbers(board);
  const picks = new Map(
    board.picks.flatMap((pick) => (pick.picked_player_id == null ? [] : [[pick.picked_player_id, pick] as const]))
  );
  const rows = [...views.values()].map((view): OutcomeRow => {
    const byRole = view.cells.map((cell) => ({ ...cell, pick: (cell.player && picks.get(cell.player.id)) ?? null }));
    return {
      view,
      byRole,
      byRound: [
        byRole.find((seat) => seat.player != null && seat.pick == null) ?? null,
        ...rounds.map((round) => byRole.find((seat) => seat.pick?.round_no === round) ?? null)
      ]
    };
  });
  const bySeat = (a: OutcomeRow, b: OutcomeRow) => a.view.team.draft_position - b.view.team.draft_position;
  if (sort === "order") return rows.sort(bySeat);
  if (sort === "avg") return rows.sort((a, b) => (b.view.avgRank ?? -1) - (a.view.avgRank ?? -1) || bySeat(a, b));
  const turn = (row: OutcomeRow) => row.byRound[rounds.indexOf(sort) + 1]?.pick?.overall_no ?? Number.MAX_SAFE_INTEGER;
  return rows.sort((a, b) => turn(a) - turn(b) || bySeat(a, b));
}
