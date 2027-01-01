import type { NotificationAdminItem } from "@/types/notification.types";

/** The kinds the operator RPC accepts; the announcement owns another screen. */
export const KINDS = [
  "team_invite.received",
  "team_invite.answered",
  "registration.approved",
  "registration.rejected",
  "registration.incomplete",
  "tournament.reserve",
  "registration.opened",
  "registration.invite",
  "check_in.opened",
  "check_in.closing",
  "tournament.tomorrow",
  "encounter.report_disputed",
  "encounter.dispute_review",
  "encounter.scheduled",
  "encounter.soon",
  "encounter.logs_missing",
  "encounter.on_air",
  "mix.ban_room_opened",
  "mix.draft_started",
  "mix.soon",
  "team.kicked",
  "team.rejected",
  "team.disbanded",
  "predictions.settled",
  "favorite.registered",
  "favorite.playing",
  "favorite.live",
  "favorite.placed"
] as const;

export const KIND_PARAM = "kind";

/**
 * Read off the stamp rather than asked of the backend: the inbox reads filter on
 * exactly this window, so a stored flag could disagree with who actually still
 * sees the row.
 */
export function isRetired(row: NotificationAdminItem): boolean {
  return row.expires_at != null && new Date(row.expires_at).getTime() <= Date.now();
}
