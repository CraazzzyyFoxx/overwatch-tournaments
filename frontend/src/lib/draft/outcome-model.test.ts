import { describe, expect, it } from "vitest";

import type { DraftBoard, DraftPick, DraftPlayer } from "@/types/draft.types";

import { outcomeRows } from "./outcome-model";
import { buildTeamViews } from "./room-model";

const role = (code: string) => ({ dimension: "player_role", role: code });

const player = (id: number, teamId: number, rank: number, captain = false) =>
  ({
    id,
    display: { name: `P${id}`, tag: null, canonical: null, snapshot: null },
    primary_role: role(captain ? "tank" : "damage"),
    secondary_roles: [],
    captain_role: captain ? role("tank") : null,
    role_ranks: { [captain ? "tank" : "damage"]: rank },
    status: "picked",
    is_captain: captain,
    drafted_by_team_id: teamId
  }) as unknown as DraftPlayer;

const pick = (no: number, round: number, teamId: number, playerId: number | null) =>
  ({
    id: no,
    overall_no: no,
    round_no: round,
    pick_in_round: 1,
    draft_team_id: teamId,
    picked_player_id: playerId,
    status: playerId == null ? "skipped" : "completed",
    target_role: playerId == null ? null : role("damage")
  }) as unknown as DraftPick;

const board = {
  session: { roster_shape: { slots: { tank: 1, damage: 2 }, team_size: 3, flex_slots: 0, has_role_slots: true } },
  teams: [
    { id: 1, name: "One", draft_position: 1 },
    { id: 2, name: "Two", draft_position: 2 }
  ],
  // The second round runs backwards, and team 1 misses it.
  picks: [pick(1, 1, 1, 11), pick(2, 1, 2, 21), pick(3, 2, 2, 22), pick(4, 2, 1, null)],
  players: [player(10, 1, 3000, true), player(11, 1, 3000), player(20, 2, 4000, true), player(21, 2, 3500), player(22, 2, 3600)]
} as unknown as DraftBoard;

const names = (sort: Parameters<typeof outcomeRows>[2]) =>
  outcomeRows(board, buildTeamViews(board), sort).map((row) => row.view.team.name);

describe("outcomeRows", () => {
  it("lays the captain and every round's pick side by side, a missed round empty", () => {
    const [one, two] = outcomeRows(board, buildTeamViews(board), "order");
    expect(one.byRound.map((seat) => seat?.player?.id ?? null)).toEqual([10, 11, null]);
    expect(two.byRound.map((seat) => seat?.player?.id ?? null)).toEqual([20, 21, 22]);
    expect(two.byRole.map((seat) => seat.pick?.overall_no ?? null)).toEqual([null, 2, 3]);
  });

  it("sorts by seat, by average and by the order a round was picked in", () => {
    expect(names("order")).toEqual(["One", "Two"]);
    expect(names("avg")).toEqual(["Two", "One"]);
    expect(names(1)).toEqual(["One", "Two"]);
    // Nobody picked for team 1 in round two: it goes last, not first.
    expect(names(2)).toEqual(["Two", "One"]);
  });
});
