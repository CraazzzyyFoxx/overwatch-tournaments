import type { DraftJournalEntry, DraftPick } from "@/types/draft.types";

export const JOURNAL_FILTERS = ["all", "picks", "organizer"] as const;
export type JournalFilter = (typeof JOURNAL_FILTERS)[number];

export interface JournalRow {
  entry: DraftJournalEntry;
  /** The round of the pick it is about, else of the entry before it; `null` before the first pick. */
  round: number | null;
  /** Whom an override replaced, or whom a rollback sent back to the pool. */
  previousPlayerId: number | null;
  /** How long the pick took, pauses left out; `null` when the log does not hold the start of its clock. */
  tookMs: number | null;
}

export function isPickAction(action: string): boolean {
  return action === "pick_made" || action === "pick_autopicked" || action === "pick_overridden";
}

export function matchesJournalFilter({ entry }: JournalRow, filter: JournalFilter): boolean {
  if (filter === "picks") return isPickAction(entry.action);
  // Everything somebody did besides a captain picking on their turn.
  if (filter === "organizer") return entry.actor_auth_user_id != null && entry.action !== "pick_made";
  return true;
}

/**
 * The log, newest first, with what a single entry does not say and its neighbours do: the round, the player an
 * override or a rollback took away, and how long a captain thought.
 */
export function journalRows(entries: readonly DraftJournalEntry[], picks: readonly DraftPick[]): JournalRow[] {
  const roundOf = new Map(picks.map((pick) => [pick.overall_no, pick.round_no]));
  const holder = new Map<number, number>();
  const rows: JournalRow[] = [];
  let round: number | null = null;
  // The clock of the pick in play: time already spent on it (`null`: its start is not in the log) and since when it runs.
  let spent: number | null = null;
  let since: number | null = null;
  let paused = false;

  for (const entry of [...entries].sort((left, right) => left.id - right.id)) {
    const at = Date.parse(entry.created_at);
    const pickNo = entry.pick_no;
    const held = pickNo == null ? null : (holder.get(pickNo) ?? null);
    let previousPlayerId: number | null = null;
    let tookMs: number | null = null;
    round = (pickNo == null ? undefined : roundOf.get(pickNo)) ?? round;

    if (isPickAction(entry.action)) {
      previousPlayerId = held === entry.player_id ? null : held;
      if (pickNo != null && entry.player_id != null) holder.set(pickNo, entry.player_id);
      // A pick replaced after the fact leaves the running clock alone.
      if (held == null) {
        tookMs = spent == null ? null : spent + (since == null ? 0 : at - since);
        spent = 0;
        since = paused ? null : at;
      }
    } else if (entry.action === "started" || entry.action === "resumed") {
      if (entry.action === "started") spent = 0;
      since = at;
      paused = false;
    } else if (entry.action === "paused") {
      if (spent != null && since != null) spent += at - since;
      since = null;
      paused = true;
    } else if (entry.action === "rollback") {
      previousPlayerId = held;
      if (pickNo != null) holder.delete(pickNo);
      // The pick comes back paused, on a full clock.
      spent = 0;
      since = null;
      paused = true;
    }
    rows.push({ entry, round, previousPlayerId, tookMs });
  }
  return rows.reverse();
}

/** Consecutive rows of one round, in the order given. */
export function journalRounds(rows: readonly JournalRow[]): JournalRow[][] {
  const groups: JournalRow[][] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last[0].round === row.round) last.push(row);
    else groups.push([row]);
  }
  return groups;
}
