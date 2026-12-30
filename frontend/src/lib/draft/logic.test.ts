import { describe, expect, it } from "vitest";

import type { RealtimeEventEnvelope } from "@/types/realtime.types";
import type { DraftBoard, DraftEventData, DraftPick, DraftPlayer, DraftTeam } from "@/types/draft.types";

import {
  applyDraftEvent,
  canConfirmPick,
  computeGating,
  draftDerivedScope,
  draftEventNeedsSnapshot,
  isUrgent,
  presenceFromEvent,
  remainingMs
} from "./logic";

function team(
  id: number,
  captainUserId: number | null,
  pos: number,
  captainAuthUserId: number | null = null
): DraftTeam {
  return {
    id,
    session_id: 1,
    captain_user_id: captainUserId,
    captain_auth_user_id: captainAuthUserId,
    name: `T${id}`,
    draft_position: pos,
    exported_team_id: null,
  };
}

function player(id: number): DraftPlayer {
  return {
    id,
    session_id: 1,
    registration_id: id * 10,
    user_id: id,
    identity: { provider: "battlenet", handle: `P${id}` }, display: { name: `P${id}`, tag: null, canonical: null, snapshot: null },
    primary_role: { dimension: "player_role", role: "damage" },
    is_flex: false,
    effective_rank: 3000,
    status: "available",
    is_captain: false,
    drafted_by_team_id: null,
    secondary_roles: [],
    role_ranks: {},
    role_sources: {},
    role_top_characters: {},
    role_sub_roles: {},
    notes: null,
    custom_fields: [],
    version: 0,
  };
}

function pick(id: number, teamId: number, status: DraftPick["status"]): DraftPick {
  return {
    id,
    session_id: 1,
    overall_no: id,
    round_no: 1,
    pick_in_round: id,
    draft_team_id: teamId,
    target_role: null,
    target_rank_value: null,
    status,
    picked_player_id: null,
    picked_by_user_id: null,
    is_autopick: false,
    is_admin_override: false,
    clock_started_at: null,
    clock_expires_at: null,
    overtime_started_at: null,
    version: 0,
  };
}

function makeBoard(): DraftBoard {
  const p1 = pick(1, 10, "on_clock");
  return {
    session: {
      id: 1,
      tournament_id: 5,
      custom_game_id: null,
      lobby_index: null,
      workspace_id: 2,
      status: "live",
      format: "snake",
      rounds: 2,
      pick_time_seconds: 45,
      overtime_seconds: 15,
      roster_shape: {
        slots: { tank: 1, damage: 2 },
        team_size: 3,
        flex_slots: 0,
        has_role_slots: true,
        draft_rounds: 2,
        source: null
      },
      current_pick_id: 1,
      pool_source: "manual",
      source_balance_id: null,
      autopick_strategy: "best_fit",
      allow_admin_override: true,
      exported_at: null,
      export_status: null,
      settings_json: {},
      version: 0,
    },
    teams: [team(10, 100, 1), team(11, 101, 2)],
    picks: [p1, pick(2, 11, "upcoming")],
    players: [player(50), player(51)],
    current_pick: p1,
    last_event_id: 0,
  };
}

function ev(type: string, data: Partial<DraftEventData>): RealtimeEventEnvelope<DraftEventData> {
  return {
    event_id: 1,
    event_type: type,
    schema_version: 1,
    occurred_at: "2026-06-05T00:00:00Z",
    actor_user_id: null,
    data: { session_id: 1, ...data },
  };
}

describe("clock math", () => {
  it("remainingMs clamps at zero and parses ISO", () => {
    const now = Date.parse("2026-06-05T00:00:00Z");
    expect(remainingMs("2026-06-05T00:00:30Z", now)).toBe(30_000);
    expect(remainingMs("2026-06-04T23:59:59Z", now)).toBe(0);
    expect(remainingMs(null, now)).toBe(0);
  });

  it("isUrgent under 10s only", () => {
    expect(isUrgent(9_000)).toBe(true);
    expect(isUrgent(10_001)).toBe(false);
    expect(isUrgent(0)).toBe(false);
  });
});

describe("applyDraftEvent", () => {
  it("pick_made marks the pick + rosters the player", () => {
    const next = applyDraftEvent(
      makeBoard(),
      ev("draft.pick_made", { pick_id: 1, draft_team_id: 10, picked_player_id: 50 })
    );
    expect(next.picks.find((p) => p.id === 1)!.status).toBe("completed");
    const picked = next.players.find((p) => p.id === 50)!;
    expect(picked.status).toBe("picked");
    expect(picked.drafted_by_team_id).toBe(10);
    expect(next.players.filter((p) => p.status === "available").map((p) => p.id)).toEqual([51]);
  });

  it("autopicked marks is_autopick", () => {
    const next = applyDraftEvent(
      makeBoard(),
      ev("draft.autopicked", { pick_id: 1, picked_player_id: 50 })
    );
    const p = next.picks.find((x) => x.id === 1)!;
    expect(p.status).toBe("autopicked");
    expect(p.is_autopick).toBe(true);
  });

  it("pick_started advances current pick + clock", () => {
    const next = applyDraftEvent(
      makeBoard(),
      ev("draft.pick_started", { pick_id: 2, clock_expires_at: "2026-06-05T00:01:00Z" })
    );
    expect(next.session.current_pick_id).toBe(2);
    expect(next.current_pick!.id).toBe(2);
    expect(next.current_pick!.clock_expires_at).toBe("2026-06-05T00:01:00Z");
  });

  it("paused/resumed/completed/cancelled set session status", () => {
    expect(applyDraftEvent(makeBoard(), ev("draft.paused", {})).session.status).toBe("paused");
    expect(applyDraftEvent(makeBoard(), ev("draft.resumed", {})).session.status).toBe("live");
    const done = applyDraftEvent(makeBoard(), ev("draft.completed", {}));
    expect(done.session.status).toBe("completed");
    expect(done.current_pick).toBeNull();
    expect(applyDraftEvent(makeBoard(), ev("draft.cancelled", {})).session.status).toBe("cancelled");
  });

  it("resumed re-arms the pick the server names, not the one the board last had", () => {
    // A board that missed a rollback still points at pick 1; the server resumes pick 2.
    const next = applyDraftEvent(
      { ...makeBoard(), session: { ...makeBoard().session, status: "paused" } },
      ev("draft.resumed", { pick_id: 2, clock_expires_at: "2026-06-05T00:00:45Z" })
    );

    expect(next.session.current_pick_id).toBe(2);
    expect(next.current_pick?.id).toBe(2);
    expect(next.current_pick?.status).toBe("on_clock");
    expect(next.current_pick?.clock_expires_at).toBe("2026-06-05T00:00:45Z");
  });

  it("rewrites that cannot be folded ask for a fresh snapshot", () => {
    expect(draftEventNeedsSnapshot(ev("draft.rollback", { status: "paused", pick_id: 1 }))).toBe(true);
    expect(draftEventNeedsSnapshot(ev("draft.blocked", { blocked_reason: "order_recalculated" }))).toBe(true);
    expect(draftEventNeedsSnapshot(ev("draft.blocked", { blocked_reason: "role_shortage" }))).toBe(false);
    expect(draftEventNeedsSnapshot(ev("draft.player_updated", { player_id: 50, player_version: 1 }))).toBe(true);
    expect(draftEventNeedsSnapshot(ev("draft.pick_made", { pick_id: 1 }))).toBe(false);
    // The fold still flips the status at once, before the snapshot lands.
    expect(applyDraftEvent(makeBoard(), ev("draft.rollback", { status: "paused" })).session.status).toBe("paused");
  });

  it("derived reads move only for the team an event touches", () => {
    const board = makeBoard();
    // A clock change moves no fit, queue or feasibility.
    expect(draftDerivedScope(board, ev("draft.clock_extended", { pick_id: 1 }))).toBeNull();
    expect(draftDerivedScope(board, ev("draft.overtime_started", { pick_id: 1 }))).toBeNull();
    expect(draftDerivedScope(board, ev("draft.paused", {}))).toBeNull();
    // A pick moves the team that made it, and the pool everyone reads.
    expect(draftDerivedScope(board, ev("draft.pick_made", { pick_id: 1, draft_team_id: 10 }))).toEqual({
      teams: 10,
      feasibility: true
    });
    // Going on the clock moves that team's autopick preview only.
    expect(draftDerivedScope(board, ev("draft.pick_started", { pick_id: 2, draft_team_id: 11 }))).toEqual({
      teams: 11,
      feasibility: false
    });
    // `resumed` may not name the team: the board's pick does.
    expect(draftDerivedScope(board, ev("draft.resumed", { pick_id: 2 }))).toEqual({ teams: 11, feasibility: false });
    // Rewrites, and events this client does not know, move everything.
    expect(draftDerivedScope(board, ev("draft.rollback", { pick_id: 1 }))).toEqual({ teams: "all", feasibility: true });
    expect(draftDerivedScope(board, ev("draft.something_new", {}))).toEqual({ teams: "all", feasibility: true });
  });

  it("presence does not mutate the board", () => {
    const board = makeBoard();
    expect(applyDraftEvent(board, ev("draft.presence", { count_bucket: "50+" }))).toBe(board);
  });

  it("is idempotent for pick_made", () => {
    const e = ev("draft.pick_made", { pick_id: 1, draft_team_id: 10, picked_player_id: 50 });
    const once = applyDraftEvent(makeBoard(), e);
    const twice = applyDraftEvent(once, e);
    expect(twice.picks.find((p) => p.id === 1)!.status).toBe("completed");
    expect(twice.players.find((p) => p.id === 50)!.status).toBe("picked");
  });

  it("does not mutate the input board", () => {
    const board = makeBoard();
    applyDraftEvent(board, ev("draft.pick_made", { pick_id: 1, picked_player_id: 50 }));
    expect(board.picks.find((p) => p.id === 1)!.status).toBe("on_clock");
    expect(board.players.every((p) => p.status === "available")).toBe(true);
  });
});

describe("computeGating", () => {
  it("captain on the clock (by linked player id)", () => {
    const g = computeGating(makeBoard(), [100], null, false);
    expect(g.isCaptain).toBe(true);
    expect(g.myTeamId).toBe(10);
    expect(g.isMyPick).toBe(true);
    expect(g.isSpectator).toBe(false);
  });

  it("captain matched by auth user id (no linked player)", () => {
    // team 10 captain_auth_user_id = 555, no player linkage
    const board = makeBoard();
    board.teams = [team(10, null, 1, 555), team(11, null, 2, 666)];
    const g = computeGating(board, [], 555, false);
    expect(g.isCaptain).toBe(true);
    expect(g.myTeamId).toBe(10);
    expect(g.isMyPick).toBe(true);
  });

  it("captain not on the clock", () => {
    const g = computeGating(makeBoard(), [101], null, false);
    expect(g.isCaptain).toBe(true);
    expect(g.isMyPick).toBe(false);
  });

  it("anonymous spectator", () => {
    const g = computeGating(makeBoard(), [], null, false);
    expect(g.isSpectator).toBe(true);
    expect(g.isMyPick).toBe(false);
  });

  it("admin is not a spectator and not my-pick", () => {
    const g = computeGating(makeBoard(), [999], null, true);
    expect(g.isAdmin).toBe(true);
    expect(g.isSpectator).toBe(false);
    expect(g.isMyPick).toBe(false);
  });
});

describe("overtime", () => {
  it("overtime_started moves the deadline and marks the phase on the current pick", () => {
    const next = applyDraftEvent(
      makeBoard(),
      ev("draft.overtime_started", {
        pick_id: 1,
        draft_team_id: 10,
        overtime_started_at: "2026-06-05T00:00:45Z",
        clock_expires_at: "2026-06-05T00:01:00Z",
        pick_version: 3
      })
    );

    // Both references: the command bar reads the clock off `current_pick`.
    expect(next.current_pick!.overtime_started_at).toBe("2026-06-05T00:00:45Z");
    expect(next.current_pick!.clock_expires_at).toBe("2026-06-05T00:01:00Z");
    expect(next.current_pick!.version).toBe(3);
    expect(next.picks.find((p) => p.id === 1)!.overtime_started_at).toBe("2026-06-05T00:00:45Z");
  });

  it("clock_extended moves the deadline and bumps the version", () => {
    const next = applyDraftEvent(
      makeBoard(),
      ev("draft.clock_extended", {
        pick_id: 1,
        clock_expires_at: "2026-06-05T00:02:00Z",
        added_seconds: 30,
        pick_version: 5
      })
    );

    expect(next.current_pick!.clock_expires_at).toBe("2026-06-05T00:02:00Z");
    expect(next.current_pick!.version).toBe(5);
  });

  it("a pause carries what is left of the clock, an extension adds to it and a resume drops it", () => {
    const paused = applyDraftEvent(makeBoard(), ev("draft.paused", { pick_id: 1, clock_remaining_ms: 20_000 }));
    expect(paused.current_pick!.clock_remaining_ms).toBe(20_000);

    const extended = applyDraftEvent(
      paused,
      ev("draft.clock_extended", { pick_id: 1, clock_expires_at: null, clock_remaining_ms: 50_000, pick_version: 5 })
    );
    expect(extended.current_pick!.clock_remaining_ms).toBe(50_000);

    const resumed = applyDraftEvent(extended, ev("draft.resumed", { pick_id: 1, clock_expires_at: "2026-06-05T00:02:00Z" }));
    expect(resumed.current_pick!.clock_remaining_ms).toBeNull();
  });

  it("a pick going on the clock starts on its main clock", () => {
    // A rollback can put a pick that already ran into overtime back on the
    // clock; carrying the old marker over would render a fresh pick as expired.
    const board = makeBoard();
    board.picks = board.picks.map((p) =>
      p.id === 2 ? { ...p, overtime_started_at: "2026-06-05T00:00:45Z" } : p
    );
    const next = applyDraftEvent(
      board,
      ev("draft.pick_started", { pick_id: 2, clock_expires_at: "2026-06-05T00:01:00Z" })
    );

    expect(next.current_pick!.overtime_started_at).toBeNull();
  });
});

describe("draft safety state", () => {
  it("applies resolved role, rank, and authoritative pick version", () => {
    const next = applyDraftEvent(
      makeBoard(),
      ev("draft.pick_made", {
        pick_id: 1,
        picked_player_id: 50,
        target_role: { dimension: "player_role", role: "support" },
        target_rank_value: 2875,
        pick_version: 4
      })
    );

    const resolved = next.picks.find((p) => p.id === 1)!;
    expect(resolved.target_role).toEqual({ dimension: "player_role", role: "support" });
    expect(resolved.target_rank_value).toBe(2875);
    expect(resolved.version).toBe(4);
  });

  it("an explicit open-slot event clears a previously cached role", () => {
    const board = makeBoard();
    board.picks[0].target_role = { dimension: "player_role", role: "support" };
    const next = applyDraftEvent(board, ev("draft.pick_made", {
      pick_id: board.picks[0].id, picked_player_id: 50, target_role: null
    }));
    expect(next.picks[0].target_role).toBeNull();
  });

  it("pauses on blocked while keeping the current pick unresolved", () => {
    const next = applyDraftEvent(
      makeBoard(),
      ev("draft.blocked", { blocked_reason: "role_shortage", reason: "draft_progress" })
    );

    expect(next.session.status).toBe("paused");
    expect(next.session.blocked_reason).toBe("role_shortage");
    expect(next.current_pick?.status).toBe("on_clock");
  });

  // Pre-rename shape: `reason` carried the block reason before it became the
  // gateway's cache-scoping field. Replay can still hand us one of these.
  it("reads the block reason off the legacy reason field", () => {
    const next = applyDraftEvent(makeBoard(), ev("draft.blocked", { reason: "role_shortage" }));

    expect(next.session.blocked_reason).toBe("role_shortage");
  });

  it("builds real presence from authenticated IDs and anonymous count", () => {
    expect(
      presenceFromEvent(
        { session_id: 1, user_ids: [7, 9], anonymous_viewer_count: 3 },
        "2026-07-14T12:00:00Z"
      )
    ).toEqual({
      users: {
        7: { last_active_at: "2026-07-14T12:00:00Z" },
        9: { last_active_at: "2026-07-14T12:00:00Z" }
      },
      anonymous_viewer_count: 3
    });
  });

  it("allows confirm only while connected with current safe options", () => {
    const options = {
      pick_id: 1,
      pick_version: 4,
      draft_team_id: 10,
      options: [
        {
          player_id: 50,
          role: { dimension: "player_role", role: "support" },
          is_safe: true,
          reason_code: null,
          unmatched_slots: [],
          blocking_player_ids: []
        }
      ]
    };

    expect(canConfirmPick("connected", 4, options, { playerId: 50, role: "support" })).toBe(true);
    expect(canConfirmPick("reconnecting", 4, options, { playerId: 50, role: "support" })).toBe(false);
    expect(canConfirmPick("connected", 5, options, { playerId: 50, role: "support" })).toBe(false);
  });
});
