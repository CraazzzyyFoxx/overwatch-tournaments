import { describe, expect, it } from "vitest";

import type { DraftPickOptionsResponse, DraftPick, DraftPlayer } from "@/types/draft.types";

import {
  buildRosterByTeam,
  draftPoolView,
  filterDraftPlayers,
  normalizeTopHeroes,
  rosterRoleForPlayer,
  slotRankForPlayer,
  optionForSelection,
  playerRoles,
  parseDraftViewParams,
  withPlayedSubRoles
} from "./workspace-model";

const players = [
  { id: 1, identity: { provider: "battlenet", handle: "Zeta#1" }, display: { name: "Zeta", tag: "#1", canonical: null, snapshot: null }, primary_role: { dimension: "player_role", role: "support" }, secondary_roles: [], effective_rank: 2700 },
  { id: 2, identity: { provider: "battlenet", handle: "Alpha#2" }, display: { name: "Alpha", tag: "#2", canonical: null, snapshot: null }, primary_role: { dimension: "player_role", role: "tank" }, secondary_roles: [{ dimension: "player_role", role: "damage" }], effective_rank: 3100 }
] as DraftPlayer[];

const ROLES = ["tank", "damage", "support"];

describe("draft workspace model", () => {
  it("only resolves an exact server-approved player and role option", () => {
    const response: DraftPickOptionsResponse = {
      pick_id: 9,
      pick_version: 3,
      draft_team_id: 5,
      options: [
        { player_id: 2, role: { dimension: "player_role", role: "tank" }, is_safe: true, reason_code: null, unmatched_slots: [], blocking_player_ids: [] },
        { player_id: 2, role: { dimension: "player_role", role: "damage" }, is_safe: false, reason_code: "role_shortage", unmatched_slots: [], blocking_player_ids: [1] }
      ]
    };
    expect(optionForSelection(response, 2, "tank")?.is_safe).toBe(true);
    expect(optionForSelection(response, 2, "damage")?.reason_code).toBe("role_shortage");
    expect(optionForSelection(response, 1, "support")).toBeNull();
  });

  it("filters and sorts the public pool with URL-safe values", () => {
    expect(filterDraftPlayers(players, { role: "all", sort: "name", query: "a" }).map((player) => player.id)).toEqual([2, 1]);
    expect(filterDraftPlayers(players, { role: "damage", sort: "rank", query: "" }).map((player) => player.id)).toEqual([2]);
    expect(parseDraftViewParams(new URLSearchParams("role=oops&sort=name&view=teams&pool=all&teams=order&q=abc"), ROLES)).toEqual({
      role: "all",
      sort: "name",
      view: "teams",
      pool: "all",
      teams: "order",
      query: "abc"
    });
    // An unknown pool name falls back to the one everybody starts on.
    expect(parseDraftViewParams(new URLSearchParams("pool=oops"), ROLES).pool).toBe("available");
    // A role is a filter only when the owner game has it: League's jungle filters, Overwatch's tank does not.
    expect(parseDraftViewParams(new URLSearchParams("role=jungle"), ["top", "jungle"]).role).toBe("jungle");
    expect(parseDraftViewParams(new URLSearchParams("role=tank"), ["top", "jungle"]).role).toBe("all");
    expect(parseDraftViewParams(new URLSearchParams("role=need"), []).role).toBe("need");
  });

  it("derives role choices and rosters from the public board snapshot", () => {
    expect(playerRoles(players[1])).toEqual(["tank", "damage"]);
    const rosters = buildRosterByTeam([
      { ...players[0], status: "picked", drafted_by_team_id: 5 },
      { ...players[1], status: "available", drafted_by_team_id: null }
    ] as DraftPlayer[]);
    expect(rosters.get(5)?.map((entry) => entry.id)).toEqual([1]);
    expect(rosters.has(0)).toBe(false);
  });

  it("splits the board into the three lists the pool panel can show", () => {
    const pool = [
      { ...players[0], id: 1, status: "available" },
      { ...players[1], id: 2, status: "picked", drafted_by_team_id: 5 },
      { ...players[1], id: 3, status: "available" },
      { ...players[1], id: 4, status: "removed" }
    ] as DraftPlayer[];
    const base = { role: "all", sort: "rank", query: "" } as const;

    const available = draftPoolView(pool, { ...base, pool: "available" }, [1]);
    expect(available.filtered.map((entry) => entry.id)).toEqual([3, 1]);
    // "All" is everyone still in the draft: rostered included, removed not.
    expect(available.all.map((entry) => entry.id)).toEqual([1, 2, 3]);
    // The role chips keep counting who is LEFT whichever tab is open.
    expect(available.roleCounts.support).toBe(1);
    expect(available.roleCounts.tank).toBe(1);

    // The queue keeps its own order — it is the autopick priority — and drops
    // players another team took.
    expect(draftPoolView(pool, { ...base, pool: "shortlist" }, [1, 2, 3]).filtered.map((e) => e.id)).toEqual([1, 3]);
    expect(draftPoolView(pool, { ...base, pool: "shortlist" }, [3, 1]).filtered.map((e) => e.id)).toEqual([3, 1]);
  });

  it("narrows `need` to the roles the acting team can seat, and to nothing without one", () => {
    const pool = players.map((player) => ({ ...player, status: "available" })) as DraftPlayer[];
    const need = { role: "need", sort: "rank", query: "", pool: "available" } as const;
    expect(draftPoolView(pool, need, [], new Set(["tank"])).filtered.map((e) => e.id)).toEqual([2]);
    expect(draftPoolView(pool, need, [], new Set(["tank"])).needCount).toBe(1);
    expect(draftPoolView(pool, need, [], null).filtered).toHaveLength(2);
  });
});

const mkPlayer = (p: Partial<DraftPlayer>): DraftPlayer => ({
  id: 1, session_id: 1, registration_id: 10, user_id: null, identity: { provider: "battlenet", handle: "Ana#1" }, display: { name: "Ana", tag: "#1", canonical: null, snapshot: null },
  primary_role: { dimension: "player_role", role: "support" }, is_flex: false, effective_rank: 3000,
  status: "available", is_captain: false, drafted_by_team_id: null,
  secondary_roles: [], role_ranks: {}, role_sources: {}, role_top_characters: {}, role_sub_roles: {}, notes: null,
  custom_fields: [], version: 1, ...p,
});

describe("extended filterDraftPlayers search", () => {
  it("matches on sub_role", () => {
    const players = [mkPlayer({ id: 1, identity: { provider: "battlenet", handle: "Zed" }, display: { name: "Zed", tag: null, canonical: null, snapshot: null }, primary_role: { dimension: "player_role", role: "damage_hitscan", parent: "damage" } }), mkPlayer({ id: 2, identity: { provider: "battlenet", handle: "Boo" }, display: { name: "Boo", tag: null, canonical: null, snapshot: null }, primary_role: { dimension: "player_role", role: "support_flex", parent: "support" } })];
    const out = filterDraftPlayers(players, { role: "all", sort: "rank", query: "hitscan" });
    expect(out.map((p) => p.id)).toEqual([1]);
  });
  it("matches on role label", () => {
    const players = [mkPlayer({ id: 1, primary_role: { dimension: "player_role", role: "tank" } }), mkPlayer({ id: 2, primary_role: { dimension: "player_role", role: "support" } })];
    const out = filterDraftPlayers(players, { role: "all", sort: "rank", query: "tank" });
    expect(out.map((p) => p.id)).toEqual([1]);
  });
  it("offers a flex player only the roles the server says are playable", () => {
    // `is_flex` is never consulted server-side: a pick is validated through
    // `PlayerRoster.covers(role)`, so offering an unranked role only produced a
    // pick the server rejected. A flex player ranked on all three still gets
    // all three, because all three land in primary + secondary_roles.
    const flex = mkPlayer({
      id: 3, primary_role: { dimension: "player_role", role: "damage" }, secondary_roles: [{ dimension: "player_role", role: "tank" }], is_flex: true,
      role_ranks: { damage: 3200, tank: 3000 },
    });
    expect(playerRoles(flex)).toEqual(["damage", "tank"]);
    expect(filterDraftPlayers([flex], { role: "support", sort: "rank", query: "" })).toEqual([]);
    const fullFlex = mkPlayer({
      id: 5, primary_role: { dimension: "player_role", role: "damage" }, secondary_roles: [{ dimension: "player_role", role: "tank" }, { dimension: "player_role", role: "support" }], is_flex: true,
      role_ranks: { damage: 3200, tank: 3000, support: 2900 },
    });
    expect(playerRoles(fullFlex)).toEqual(["damage", "tank", "support"]);
    // Not flex: still exactly what was declared.
    const strict = mkPlayer({ id: 4, primary_role: { dimension: "player_role", role: "damage" }, secondary_roles: [{ dimension: "player_role", role: "tank" }] });
    expect(playerRoles(strict)).toEqual(["damage", "tank"]);
    expect(filterDraftPlayers([strict], { role: "support", sort: "rank", query: "" })).toEqual([]);
  });
});

describe("withPlayedSubRoles", () => {
  const role = (code: string) => ({ dimension: "player_role", role: code });
  const search = (pool: DraftPlayer[], query: string, subRoleName?: (slug: string) => string | null) =>
    filterDraftPlayers(pool, { role: "all", sort: "rank", query }, null, { subRoleName }).map((entry) => entry.id);

  it("keeps the registration's own sub-role and fills the other role", () => {
    const both = mkPlayer({
      user_id: 7, primary_role: role("damage"), secondary_roles: [role("support")], role_sub_roles: { damage: "flex" }
    });
    const [merged] = withPlayedSubRoles([both], new Map([[7, { damage: "hitscan", support: "light_heal" }]]));
    expect(merged.role_sub_roles).toEqual({ damage: "flex", support: "light_heal" });
    // The server's board stays as it came.
    expect(both.role_sub_roles).toEqual({ damage: "flex" });
  });

  it("adds nothing for a role the player does not offer, so the search does not find them by it", () => {
    const played = new Map([[7, { damage: "hitscan", support: "main_heal" }]]);
    const pool = withPlayedSubRoles([mkPlayer({ user_id: 7, primary_role: role("support") })], played);
    expect(pool[0].role_sub_roles).toEqual({ support: "main_heal" });
    expect(search(pool, "hitscan")).toEqual([]);
    expect(search(pool, "main_heal")).toEqual([1]);
  });

  it("is found by the sub-role's name as the row shows it", () => {
    const pool = [mkPlayer({ role_sub_roles: { support: "main_heal" } })];
    expect(search(pool, "основной хил")).toEqual([]);
    expect(search(pool, "основной хил", () => "Основной хил")).toEqual([1]);
  });

  it("returns what it was given when there is nothing to add", () => {
    const pool = [mkPlayer({ user_id: null }), mkPlayer({ id: 2, user_id: 7, role_sub_roles: { support: "flex" } })];
    expect(withPlayedSubRoles(pool, new Map())).toBe(pool);
    expect(withPlayedSubRoles(pool, new Map([[7, { support: "main_heal" }]]))).toBe(pool);
    const [stranger, filled] = withPlayedSubRoles(
      [pool[0], mkPlayer({ id: 3, user_id: 8 })],
      new Map([[8, { support: "main_heal" }]])
    );
    expect(stranger).toBe(pool[0]);
    expect(filled.role_sub_roles).toEqual({ support: "main_heal" });
  });
});

describe("normalizeTopHeroes", () => {
  it("normalizes string + object entries", () => {
    expect(normalizeTopHeroes(["ana", { slug: "kiriko", image_path: "/k.png" }])).toEqual([
      { slug: "ana", imagePath: null },
      { slug: "kiriko", imagePath: "/k.png" },
    ]);
  });
  it("handles undefined", () => {
    expect(normalizeTopHeroes(undefined)).toEqual([]);
  });
});

const ROLE_SLOTS = { has_role_slots: true };
const ALL_FLEX = { has_role_slots: false };

describe("roster role/rank", () => {
  it("uses drafted target role over primary", () => {
    const player = mkPlayer({ id: 5, primary_role: { dimension: "player_role", role: "support" }, role_ranks: { damage: 3500, support: 3000 } });
    const picks = [{ id: 9, status: "completed", picked_player_id: 5, target_role: { dimension: "player_role", role: "damage" } }] as DraftPick[];
    expect(rosterRoleForPlayer(player, picks)).toBe("damage");
    expect(slotRankForPlayer(player, "damage", ROLE_SLOTS)).toBe(3500);
  });
  it("falls back to the primary role and that role's own rank", () => {
    const player = mkPlayer({ id: 6, primary_role: { dimension: "player_role", role: "tank" }, role_ranks: { tank: 2800 } });
    expect(rosterRoleForPlayer(player, [])).toBe("tank");
    expect(slotRankForPlayer(player, "tank", ROLE_SLOTS)).toBe(2800);
  });
  it("seats a captain on the role the organizer pinned, not their lead role", () => {
    const captain = mkPlayer({
      id: 7, is_captain: true, primary_role: { dimension: "player_role", role: "tank" }, captain_role: { dimension: "player_role", role: "damage" },
      role_ranks: { tank: 2600, damage: 3900 }
    });
    expect(rosterRoleForPlayer(captain, [])).toBe("damage");
  });
  it("reports no role and no rank once every role lost its rank", () => {
    // An organizer can strip the ranks mid-draft; nothing may stand in.
    const player = mkPlayer({ id: 8, primary_role: null, secondary_roles: [], role_ranks: {} });
    expect(rosterRoleForPlayer(player, [])).toBe(null);
    expect(slotRankForPlayer(player, null, ROLE_SLOTS)).toBe(null);
    expect(playerRoles(player)).toEqual([]);
  });
  it("uses effective_rank for a pool card on a role-slotted board", () => {
    const player = mkPlayer({
      id: 9,
      primary_role: { dimension: "player_role", role: "support" },
      role_ranks: { damage: 3500, support: 3000 },
      effective_rank: 3500
    });
    expect(slotRankForPlayer(player, null, ROLE_SLOTS)).toBe(3500);
  });
  it("shows the server's effective rank under an all-flex shape", () => {
    const player = mkPlayer({
      id: 7,
      primary_role: "support",
      role_ranks: { damage: 3500, support: 3000 },
      effective_rank: 3500
    });
    expect(slotRankForPlayer(player, "support", ALL_FLEX)).toBe(3500);
    expect(slotRankForPlayer(player, "support", ROLE_SLOTS)).toBe(3000);
  });
});
