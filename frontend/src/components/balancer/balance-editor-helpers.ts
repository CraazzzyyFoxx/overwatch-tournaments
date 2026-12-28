import type {
  BalancerRosterKey,
  InternalBalancePayload,
  InternalBalancePlayer,
} from "@/types/balancer-admin.types";
import { slotCodeOrder, type RoleOntology } from "@/lib/roster/ontology";
import { OPEN_SLOT_CODE } from "@/lib/roster/shape";

import {
  calculateOffRoleCountFromPayload,
  calculateSubRoleCollisionsFromPayload,
  calculateTeamAverageValueFromPayload,
  calculateTeamDiscomfortFromPayload,
  calculateTeamTotalFromPayload,
  calculateTeamVarianceFromPayload,
  countTeamPlayers,
  sampleStdDev,
} from "@/components/balancer/balancer-page-helpers";

/**
 * How many seats each bucket has, read off the payload itself: the solver fills
 * every slot of the tournament's roster shape, so the fullest team IS the
 * shape. Moves and swaps conserve the per-bucket total, so the maximum never
 * drops below the original capacity while the payload is edited.
 */
export function rosterCapacity(payload: InternalBalancePayload): Record<BalancerRosterKey, number> {
  const capacity: Record<BalancerRosterKey, number> = {};
  for (const team of payload.teams) {
    for (const [roleKey, players] of Object.entries(team.roster)) {
      capacity[roleKey] = Math.max(capacity[roleKey] ?? 0, players?.length ?? 0);
    }
  }
  return capacity;
}

/**
 * The buckets a balance fields, in the order the owner game declares its roles: only the slots some team has
 * seats in (a 1-2-2 shape has no open row, an all-open shape only that one), declared roles first, a bucket the
 * ontology does not know after them, the open slot last — so a player is never hidden for a role the dictionary
 * lacks. Without the ontology the payload's own order stands, open slot last.
 */
export function balanceBucketKeys(
  payload: InternalBalancePayload,
  ontology: RoleOntology | null | undefined,
): BalancerRosterKey[] {
  const capacity = rosterCapacity(payload);
  const declared = slotCodeOrder(ontology);
  const position = (code: BalancerRosterKey) => {
    if (code === OPEN_SLOT_CODE) return Number.MAX_SAFE_INTEGER;
    const index = declared.indexOf(code);
    return index === -1 ? declared.length : index;
  };
  return Object.keys(capacity)
    .filter((roleKey) => capacity[roleKey] > 0)
    .sort((left, right) => position(left) - position(right));
}

export type BalancePlayerLocation = {
  teamIndex: number;
  roleKey: BalancerRosterKey;
  playerIndex: number;
};

/** The currently dragged player's role context, used to gate drop targets in the UI. */
export type BalanceActiveDrag = {
  currentRole: BalancerRosterKey;
  playableRoles: BalancerRosterKey[];
};

/**
 * Whether dropping the active drag onto `roleKey` is allowed: the player's own
 * role is always valid (same-role / cross-team move), any other role only if
 * the player can play it.
 */
export function isRoleDropAllowed(
  activeDrag: BalanceActiveDrag | null,
  roleKey: BalancerRosterKey,
): boolean {
  if (!activeDrag) {
    return true;
  }
  return roleKey === activeDrag.currentRole || activeDrag.playableRoles.includes(roleKey);
}

export type BalanceDropTarget =
  | {
      kind: "role-container";
      teamIndex: number;
      roleKey: BalancerRosterKey;
    }
  | {
      kind: "insert-slot";
      teamIndex: number;
      roleKey: BalancerRosterKey;
      insertIndex: number;
    }
  | {
      kind: "player-row";
      teamIndex: number;
      roleKey: BalancerRosterKey;
      playerIndex: number;
      playerId: string;
    };

function cloneBalancePayload(payload: InternalBalancePayload): InternalBalancePayload {
  return JSON.parse(JSON.stringify(payload)) as InternalBalancePayload;
}

export function findBalancePlayerLocation(
  payload: InternalBalancePayload,
  playerId: string,
): BalancePlayerLocation | null {
  for (const [teamIndex, team] of payload.teams.entries()) {
    for (const roleKey of Object.keys(team.roster) as BalancerRosterKey[]) {
      const playerIndex = team.roster[roleKey].findIndex((player) => player.uuid === playerId);
      if (playerIndex >= 0) {
        return { teamIndex, roleKey, playerIndex };
      }
    }
  }

  return null;
}

function parseBalanceDropContainerId(
  containerId: string,
): { teamIndex: number; roleKey: BalancerRosterKey } | null {
  // A role container is `<team>:<slot code>`; the row and insert-slot droppables are prefixed `player-…:`.
  const match = /^(\d+):([^:]+)$/.exec(containerId);
  return match ? { teamIndex: Number(match[1]), roleKey: match[2] } : null;
}

export function resolveBalanceDropTarget(
  overId: string | null,
  data: unknown,
): BalanceDropTarget | null {
  if (typeof data === "object" && data !== null && "kind" in data) {
    if (
      data.kind === "role-container" &&
      "teamIndex" in data &&
      "roleKey" in data
    ) {
      return data as BalanceDropTarget;
    }

    if (
      data.kind === "insert-slot" &&
      "teamIndex" in data &&
      "roleKey" in data &&
      "insertIndex" in data
    ) {
      return data as BalanceDropTarget;
    }

    if (
      data.kind === "player-row" &&
      "teamIndex" in data &&
      "roleKey" in data &&
      "playerIndex" in data &&
      "playerId" in data
    ) {
      return data as BalanceDropTarget;
    }
  }

  if (!overId) {
    return null;
  }

  const parsedContainer = parseBalanceDropContainerId(overId);
  if (!parsedContainer) {
    return null;
  }

  return {
    kind: "role-container",
    teamIndex: parsedContainer.teamIndex,
    roleKey: parsedContainer.roleKey,
  };
}

export function parseInternalBalancePlayerId(player: InternalBalancePlayer): number | null {
  const parsed = Number(player.uuid);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Whether a player is eligible to occupy a given role slot. Mirrors the
 * backend `Player.can_play` (a role is playable iff the player has a positive
 * rating for it). Falls back to declared `role_preferences` for legacy payloads
 * that predate `all_ratings`.
 */
export function canPlayerPlayRole(
  player: InternalBalancePlayer,
  roleKey: BalancerRosterKey,
): boolean {
  const ratings = player.all_ratings;
  if (ratings && Object.keys(ratings).length > 0) {
    return (ratings[roleKey] ?? 0) > 0;
  }
  return player.role_preferences.includes(roleKey);
}

export function moveBalancePlayer(
  payload: InternalBalancePayload,
  activeId: string,
  target: BalanceDropTarget | null,
): InternalBalancePayload | null {
  if (!target) {
    return null;
  }

  const from = findBalancePlayerLocation(payload, activeId);
  if (!from) {
    return null;
  }

  const next = cloneBalancePayload(payload);
  const capacity = rosterCapacity(payload);
  const sourcePlayers = next.teams[from.teamIndex].roster[from.roleKey];
  const [player] = sourcePlayers.splice(from.playerIndex, 1);
  if (!player) {
    return null;
  }

  const targetPlayers = next.teams[target.teamIndex].roster[target.roleKey];

  if (target.kind === "insert-slot") {
    const insertIndex =
      from.teamIndex === target.teamIndex &&
      from.roleKey === target.roleKey &&
      target.insertIndex > from.playerIndex
        ? target.insertIndex - 1
        : target.insertIndex;

    if (
      from.teamIndex === target.teamIndex &&
      from.roleKey === target.roleKey &&
      insertIndex === from.playerIndex
    ) {
      return null;
    }

    if (
      from.teamIndex !== target.teamIndex ||
      from.roleKey !== target.roleKey
    ) {
      if (targetPlayers.length >= capacity[target.roleKey]) {
        return null;
      }

      if (from.roleKey !== target.roleKey && !canPlayerPlayRole(player, target.roleKey)) {
        return null;
      }

      assignPlayerToRole(player, target.roleKey);
    }

    targetPlayers.splice(Math.min(insertIndex, targetPlayers.length), 0, player);
    return recalculateBalancePayloadStats(next);
  }

  if (target.kind === "player-row") {
    if (
      from.teamIndex === target.teamIndex &&
      from.roleKey === target.roleKey &&
      from.playerIndex === target.playerIndex
    ) {
      return null;
    }

    if (from.teamIndex === target.teamIndex && from.roleKey === target.roleKey) {
      const insertIndex = Math.min(target.playerIndex, sourcePlayers.length);
      sourcePlayers.splice(insertIndex, 0, player);
      return recalculateBalancePayloadStats(next);
    }

    if (targetPlayers.length < capacity[target.roleKey]) {
      if (from.roleKey !== target.roleKey && !canPlayerPlayRole(player, target.roleKey)) {
        return null;
      }

      assignPlayerToRole(player, target.roleKey);
      targetPlayers.splice(Math.min(target.playerIndex, targetPlayers.length), 0, player);
      return recalculateBalancePayloadStats(next);
    }

    const targetPlayer = targetPlayers[target.playerIndex];
    if (!targetPlayer) {
      return null;
    }

    // Swap across different roles: both players change role, so both must be
    // eligible for the role they land in.
    if (
      from.roleKey !== target.roleKey &&
      (!canPlayerPlayRole(player, target.roleKey) ||
        !canPlayerPlayRole(targetPlayer, from.roleKey))
    ) {
      return null;
    }

    targetPlayers.splice(target.playerIndex, 1, player);
    sourcePlayers.splice(from.playerIndex, 0, targetPlayer);
    assignPlayerToRole(player, target.roleKey);
    assignPlayerToRole(targetPlayer, from.roleKey);
    return recalculateBalancePayloadStats(next);
  }

  if (from.teamIndex === target.teamIndex && from.roleKey === target.roleKey) {
    if (from.playerIndex === sourcePlayers.length) {
      return null;
    }

    sourcePlayers.push(player);
    return recalculateBalancePayloadStats(next);
  }

  if (targetPlayers.length >= capacity[target.roleKey]) {
    return null;
  }

  if (from.roleKey !== target.roleKey && !canPlayerPlayRole(player, target.roleKey)) {
    return null;
  }

  assignPlayerToRole(player, target.roleKey);
  targetPlayers.push(player);

  return recalculateBalancePayloadStats(next);
}

/**
 * Per-role discomfort, derived the same way the backend builds `discomfort_map`
 * (entities.py): flex players are comfortable on any role they can play; an
 * in-preference role costs 100 per step down the list; an off-preference role
 * costs 1000 if playable, 5000 if not. Used as a fallback when the solver's
 * `all_discomforts` snapshot is absent (legacy payloads).
 */
export function deriveRoleDiscomfort(
  player: InternalBalancePlayer,
  roleKey: BalancerRosterKey,
): number {
  const playable = canPlayerPlayRole(player, roleKey);
  if (player.is_flex && playable) {
    return 0;
  }
  const preferenceIndex = player.role_preferences.indexOf(roleKey);
  if (preferenceIndex >= 0) {
    return preferenceIndex * 100;
  }
  return playable ? 1000 : 5000;
}

/**
 * Re-rate a player for the role bucket they now occupy. Unlike the previous
 * `applyAssignedRolePreference`, this does NOT reorder `role_preferences`
 * (the original order is the source of truth for primary role + discomfort);
 * the assigned role is implied by the roster bucket. `assigned_rating` and
 * `role_discomfort` are snapped to the new role's values.
 */
function assignPlayerToRole(player: InternalBalancePlayer, roleKey: BalancerRosterKey): void {
  const rating = player.all_ratings?.[roleKey];
  if (typeof rating === "number" && rating > 0) {
    player.assigned_rating = rating;
  }
  player.role_discomfort = player.all_discomforts?.[roleKey] ?? deriveRoleDiscomfort(player, roleKey);
}

function recalculateBalancePayloadStats(
  next: InternalBalancePayload,
): InternalBalancePayload {
  next.teams = next.teams.map((team) => {
    const discomfort = calculateTeamDiscomfortFromPayload(team);
    return {
      ...team,
      average_mmr: calculateTeamAverageValueFromPayload(team),
      rating_variance: calculateTeamVarianceFromPayload(team),
      total_discomfort: discomfort.total,
      max_discomfort: discomfort.max,
    };
  });

  next.statistics = { ...recalculateBalanceStatistics(next), ...UNSOLVED };
  return next;
}

/** The solver's own scores of the rosters it returned. Moved by hand, they are other rosters, saved ones included. */
const UNSOLVED = {
  balance_objective: null,
  comfort_objective: null,
  balance_objective_norm: null,
  comfort_objective_norm: null,
  composite_score: null,
};

/**
 * Recompute the aggregate statistics block from the current rosters, mirroring
 * `result_serializer.teams_to_json`. Solver-only objective scores
 * (balance/comfort/composite) cannot be recomputed client-side and are left
 * as they were given.
 */
export function recalculateBalanceStatistics(
  payload: InternalBalancePayload,
): InternalBalancePayload["statistics"] {
  const previous = payload.statistics ?? {};
  const teams = payload.teams;
  if (teams.length === 0) {
    return previous;
  }

  const { feasibility } = previous;
  const teamAverages = teams.map((team) => calculateTeamAverageValueFromPayload(team));
  const teamTotals = teams.map((team) => calculateTeamTotalFromPayload(team));
  const totalPlaced = teams.reduce((sum, team) => sum + countTeamPlayers(team), 0);
  const offRoleCount = teams.reduce(
    (sum, team) => sum + calculateOffRoleCountFromPayload(team),
    0,
  );
  const subRoleCollisions = teams.reduce(
    (sum, team) => sum + calculateSubRoleCollisionsFromPayload(team),
    0,
  );

  return {
    ...previous,
    // `total_teams`/`players_per_team` mirror `result_serializer.teams_to_json`
    // (roster slot count = the largest roster) and are required by the save
    // endpoint's `Statistics` schema, so they are always written, not inherited.
    total_teams: teams.length,
    players_per_team: Math.max(...teams.map((team) => countTeamPlayers(team))),
    average_mmr: mean(teamAverages),
    mmr_std_dev: sampleStdDev(teamAverages),
    average_total_rating: mean(teamTotals),
    total_rating_std_dev: sampleStdDev(teamTotals),
    max_total_rating_gap: teamTotals.length > 0 ? Math.max(...teamTotals) - Math.min(...teamTotals) : 0,
    off_role_count: offRoleCount,
    off_role_rate: totalPlaced > 0 ? offRoleCount / totalPlaced : 0,
    // How far above the least this pool allows: the floor is the pool's, so it outlives a move, the distance does not.
    ...(feasibility
      ? { off_role_above_minimum: Math.max(0, offRoleCount - feasibility.structural_min_off_role) }
      : undefined),
    sub_role_collision_count: subRoleCollisions,
  };
}

function mean(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
