import type {
  RegistrationRankAutofillPlayer,
  RegistrationRankAutofillRole,
  RegistrationTypedRank
} from "@/types/balancer-admin.types";

/** One player's typed values by {@link roleKey}; `null` is a field the organizer emptied. */
export type PlayerRankEdits = Readonly<Record<string, number | null>>;
/**
 * Ranks by registration id: what the organizer typed (a field left at its starting rank has no entry), or saved ranks
 * he decided against.
 */
export type RankEdits = Readonly<Record<number, PlayerRankEdits>>;

export interface RankTableOptions {
  /** A field starts with the chain's rank even when the registration has its own. */
  overwrite: boolean;
  /** A player with a rank on some roles only is selected too. */
  allowPartial: boolean;
  addToBalancer: boolean;
}

export function roleKey(role: Pick<RegistrationRankAutofillRole, "role">): string {
  return `${role.role.dimension}:${role.role.role}`;
}

/** What the field holds before anyone touches it. */
export function startRank(role: RegistrationRankAutofillRole, overwrite: boolean): number | null {
  return overwrite
    ? (role.parsed_rank_value ?? role.current_rank_value)
    : (role.current_rank_value ?? role.parsed_rank_value);
}

export function shownRank(
  role: RegistrationRankAutofillRole,
  edits: PlayerRankEdits | undefined,
  overwrite: boolean
): number | null {
  const typed = edits?.[roleKey(role)];
  return typed === undefined ? startRank(role, overwrite) : typed;
}

/** Whether saving `rank` would change the registration; an emptied field leaves its saved rank alone. */
export function changesRank(role: RegistrationRankAutofillRole, rank: number | null): boolean {
  return rank !== null && rank !== role.current_rank_value;
}

/** Nothing is saved, inherited or entered for the role. */
export function needsRank(role: RegistrationRankAutofillRole, rank: number | null): boolean {
  return rank === null && role.current_rank_value === null && role.is_ranked !== true;
}

export function playerLabel(player: RegistrationRankAutofillPlayer): string {
  return player.identity?.handle ?? player.display_name ?? `#${player.registration_id}`;
}

/** The saved rank of some role disagrees with the chain's. */
export function hasMismatch(player: RegistrationRankAutofillPlayer): boolean {
  return player.roles.some(
    (role) =>
      role.current_rank_value !== null &&
      role.parsed_rank_value !== null &&
      role.current_rank_value !== role.parsed_rank_value
  );
}

export interface PlayerPlan {
  /** Ranks a save would change. */
  changes: number;
  /** A save would put the player into the balancer. */
  joins: boolean;
  /** Something typed here is not saved yet. */
  edited: boolean;
  /** Whether the line is selected while the organizer has not decided it himself. */
  selected: boolean;
}

export function planPlayer(
  player: RegistrationRankAutofillPlayer,
  edits: PlayerRankEdits | undefined,
  { overwrite, allowPartial, addToBalancer }: RankTableOptions
): PlayerPlan {
  let changes = 0;
  let ranked = 0;
  let missing = 0;
  let edited = false;
  for (const role of player.roles) {
    const rank = shownRank(role, edits, overwrite);
    if (needsRank(role, rank)) missing += 1;
    const changed = changesRank(role, rank);
    // The server's own rule: a zero is no rank, and a field that changes nothing leaves what the role has now.
    if (changed ? Number(rank) > 0 : role.is_ranked) ranked += 1;
    if (!changed) continue;
    changes += 1;
    edited ||= edits?.[roleKey(role)] !== undefined;
  }
  const ready =
    player.pool_rule === "ready" ||
    (ranked > 0 && (player.pool_rule === "any_role" || ranked === player.roles.length));
  const joins = addToBalancer && player.can_join_balancer === true && ready;
  return {
    changes,
    joins,
    edited,
    selected: edited || ((changes > 0 || joins) && (allowPartial || missing === 0 || ready))
  };
}

/**
 * The ranks a save would change, each beside the saved rank it replaces: for a typed one the rank `seen` when it was
 * typed, whatever a later read says, so that the server refuses to write over a rank the organizer never decided on.
 */
export function typedRanks(
  player: RegistrationRankAutofillPlayer,
  edits: PlayerRankEdits | undefined,
  seen: PlayerRankEdits | undefined,
  overwrite: boolean
): RegistrationTypedRank[] {
  return player.roles.flatMap((role) => {
    const rank = shownRank(role, edits, overwrite);
    const saved = seen?.[roleKey(role)];
    return rank === null || !changesRank(role, rank)
      ? []
      : [
          {
            registration_id: player.registration_id,
            role: role.role,
            rank_value: rank,
            expected_rank_value: saved === undefined ? role.current_rank_value : saved
          }
        ];
  });
}

/** `edits` with one field set, or dropped when `rank` is `undefined` (back at its starting rank). */
export function withEdit(
  edits: RankEdits,
  registrationId: number,
  key: string,
  rank: number | null | undefined
): RankEdits {
  const current = edits[registrationId];
  if (current?.[key] === rank) return edits;
  const { [key]: _dropped, ...rest } = current ?? {};
  return { ...edits, [registrationId]: rank === undefined ? rest : { ...rest, [key]: rank } };
}

/** `ranks` without these players: their fields are saved. */
export function withoutPlayers(ranks: RankEdits, registrationIds: readonly number[]): RankEdits {
  const gone = new Set(registrationIds.map(String));
  return Object.fromEntries(Object.entries(ranks).filter(([id]) => !gone.has(id)));
}
