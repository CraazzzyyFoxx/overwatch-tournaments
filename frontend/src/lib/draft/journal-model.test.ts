import { describe, expect, test } from "vitest";

import type { DraftJournalEntry, DraftPick } from "@/types/draft.types";

import { journalRounds, journalRows, matchesJournalFilter, type JournalRow } from "./journal-model";

const picks = [1, 2, 3, 4].map((no) => ({ overall_no: no, round_no: no <= 2 ? 1 : 2 }) as DraftPick);

function entry(id: number, second: number, action: string, patch: Partial<DraftJournalEntry> = {}): DraftJournalEntry {
  return {
    id,
    created_at: new Date(Date.UTC(2026, 9, 3, 18, 0, second)).toISOString(),
    action,
    actor_auth_user_id: null,
    actor_name: null,
    reason: null,
    pick_no: null,
    team_id: null,
    player_id: null,
    role: null,
    seconds: null,
    ...patch
  };
}

/** Newest first, as the server sends it. */
const log = (...entries: DraftJournalEntry[]) => journalRows([...entries].reverse(), picks);
const byId = (rows: readonly JournalRow[], id: number) => rows.find((row) => row.entry.id === id);

describe("journalRows", () => {
  test("counts a captain's time from the pick before, without the pauses", () => {
    const rows = log(
      entry(1, 0, "started", { pick_no: 1 }),
      entry(2, 10, "pick_made", { pick_no: 1, player_id: 7 }),
      entry(3, 15, "paused", { pick_no: 2 }),
      entry(4, 45, "resumed", { pick_no: 2 }),
      entry(5, 52, "pick_made", { pick_no: 2, player_id: 8 })
    );

    expect(byId(rows, 2)?.tookMs).toBe(10_000);
    expect(byId(rows, 5)?.tookMs).toBe(12_000);
  });

  test("claims no time for a pick whose clock started before the log does", () => {
    const rows = log(
      entry(1, 20, "resumed", { pick_no: 1 }),
      entry(2, 30, "pick_made", { pick_no: 1, player_id: 7 }),
      entry(3, 34, "pick_made", { pick_no: 2, player_id: 8 })
    );

    expect(byId(rows, 2)?.tookMs).toBeNull();
    expect(byId(rows, 3)?.tookMs).toBe(4_000);
  });

  test("names who an override replaced, and leaves the running clock alone", () => {
    const rows = log(
      entry(1, 0, "started", { pick_no: 1 }),
      entry(2, 10, "pick_made", { pick_no: 1, player_id: 7 }),
      entry(3, 14, "pick_overridden", { pick_no: 1, player_id: 9 }),
      entry(4, 25, "pick_made", { pick_no: 2, player_id: 8 })
    );

    expect(byId(rows, 3)).toMatchObject({ previousPlayerId: 7, tookMs: null });
    expect(byId(rows, 4)?.tookMs).toBe(15_000);
  });

  test("names who a rollback freed, once: the pick made again replaces nobody", () => {
    const rows = log(
      entry(1, 0, "started", { pick_no: 1 }),
      entry(2, 10, "pick_made", { pick_no: 1, player_id: 7 }),
      entry(3, 12, "rollback", { pick_no: 1 }),
      entry(4, 30, "resumed", { pick_no: 1 }),
      entry(5, 36, "pick_made", { pick_no: 1, player_id: 8 })
    );

    expect(byId(rows, 3)?.previousPlayerId).toBe(7);
    expect(byId(rows, 5)).toMatchObject({ previousPlayerId: null, tookMs: 6_000 });
  });

  test("groups by round; an entry about no pick stays with the one before it", () => {
    const groups = journalRounds(
      log(
        entry(1, 0, "started", { pick_no: 1 }),
        entry(2, 1, "pick_made", { pick_no: 1, player_id: 7 }),
        entry(3, 2, "pick_made", { pick_no: 3, player_id: 8 }),
        entry(4, 3, "completed")
      )
    );

    expect(groups.map((rows) => [rows[0].round, rows.map((row) => row.entry.id)])).toEqual([
      [2, [4, 3]],
      [1, [2, 1]]
    ]);
  });
});

test("the organizer filter keeps what an organizer did, not captains' picks or the clock's", () => {
  const rows = log(
    entry(1, 0, "started", { actor_auth_user_id: 1 }),
    entry(2, 1, "pick_made", { actor_auth_user_id: 2, pick_no: 1, player_id: 7 }),
    entry(3, 2, "pick_autopicked", { pick_no: 2, player_id: 8 }),
    entry(4, 3, "pick_autopicked", { actor_auth_user_id: 1, pick_no: 3, player_id: 9 })
  );

  expect(rows.filter((row) => matchesJournalFilter(row, "organizer")).map((row) => row.entry.id)).toEqual([4, 1]);
  expect(rows.filter((row) => matchesJournalFilter(row, "picks")).map((row) => row.entry.id)).toEqual([4, 3, 2]);
});
