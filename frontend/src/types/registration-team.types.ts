/**
 * Team registration: the pre-formation domain.
 *
 * NOT to be confused with `Team` in `team.types.ts`, which is the POST-balancer
 * materialized `tournament.team` row. These are registered teams that have not
 * been exported yet; the link between the two is `exported_team_id`.
 *
 * Mirrors `backend/tournament-service/src/schemas/registration_team.py`.
 */

import type { Narrow, Schema } from "@/types/api";

/** A registered team's lifecycle. `complete` is NOT terminal — a captain may
 *  still swap a player before the organizer exports. */
export type RegistrationTeamStatus = "forming" | "complete" | "rejected" | "disbanded";

type RegistrationTeamInviteState = "pending" | "accepted" | "declined" | "revoked";

export type RegistrationTeamMember = Schema<"tournament.RegistrationTeamMemberRead">;

export type RegistrationTeamInvite = Narrow<
  Schema<"tournament.RegistrationTeamInviteRead">,
  { state: RegistrationTeamInviteState }
>;

export type RegistrationTeam = Narrow<
  Schema<"tournament.RegistrationTeamRead">,
  {
    status: RegistrationTeamStatus;
    invites: RegistrationTeamInvite[];
    admission: "pending" | "accepted" | "waitlisted";
  }
>;

export type RegistrationTeamListResponse = Narrow<
  Schema<"tournament.RegistrationTeamListResponse">,
  { items: RegistrationTeam[] }
>;

/** What the organizer's export reports back: teams materialized into
 *  `tournament.team`, the rows it replaced, the players it created, and every
 *  roster it refused with the code saying why. */
export interface RegistrationTeamExportResult {
  removed_teams: number;
  imported_teams: number;
  created_players: number;
  skipped: { team_id: number; name: string; code: string }[];
}

/** The raw invite token rides back exactly once, alongside the created invite. */
export interface RegistrationTeamInviteCreated extends RegistrationTeamInvite {
  token: string | null;
}

// ── request payloads ────────────────────────────────────────────────────────

export type RegistrationTeamCreateInput = Schema<"tournament.RegistrationTeamCreateRequest">;

export type RegistrationTeamInviteInput = Schema<"tournament.RegistrationTeamInviteCreateRequest">;

export type RegistrationTeamAcceptInput = Schema<"tournament.RegistrationTeamAcceptRequest">;

/**
 * What a shared invite link reveals before its holder signs in.
 *
 * Deliberately roster-free: whoever holds the token is not a member yet. It
 * carries `state` AND `is_redeemable` because those answer different questions —
 * the state says what happened to the invite, redeemability says whether the
 * accept form is worth showing. An expired-but-pending invite is both.
 */
export type RegistrationTeamInvitePreview = Schema<"tournament.RegistrationTeamInvitePreview">;

/**
 * A registrant on no team, as the captain's invite picker lists them.
 *
 * Everything here is already on the public participants list — the account
 * requirement on the endpoint exists because the only use of this list is to act
 * on it, not because the data is sensitive.
 */
export type RegistrationFreeAgent = Schema<"tournament.RegistrationFreeAgentRead">;

export type RegistrationFreeAgentListResponse = Schema<"tournament.RegistrationFreeAgentListResponse">;

/**
 * An invite addressed to the current user.
 *
 * Distinct from `RegistrationTeamInvitePreview`, which answers the same question
 * for a LINK held by a stranger. A targeted invite carries no token at all, so
 * this read is the only way its recipient can learn it exists.
 */
export type RegistrationTeamInviteOffer = Schema<"tournament.RegistrationTeamInviteOffer">;

export type RegistrationTeamInviteOfferListResponse = Schema<"tournament.RegistrationTeamInviteOfferListResponse">;

/**
 * The history and the cap standing it explains.
 *
 * They ship together because apart they are a riddle: the cap counts every
 * invite ever issued while only pending ones were ever visible, so a captain
 * refused at the ceiling had no way to see where it went.
 */
export type RegistrationTeamInviteHistoryResponse = Schema<"tournament.RegistrationTeamInviteHistoryResponse">;
