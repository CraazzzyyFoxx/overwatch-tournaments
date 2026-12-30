import { SITE_URL_OBJ } from "@/config/site";
import { announcementHref } from "@/lib/notifications/announcement-text";
import { favoritePlayers } from "@/lib/notifications/favorite-players";
import { recapReady } from "@/lib/notifications/recap-ready";
import { getPlayerSlug } from "@/lib/player";
import { tournamentHref } from "@/lib/tournament/url";
import type { NotificationItem } from "@/types/notification.types";

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** System destinations come from known routes, never an arbitrary payload href. */
export function notificationHref(item: NotificationItem): string | null {
  const { kind, payload } = item;

  switch (kind) {
    case "announcement.published":
      return announcementHref(payload);
    case "team_invite.received":
    case "registration.approved":
    case "registration.rejected":
    case "registration.incomplete":
    case "team.kicked":
    case "team.rejected":
    case "team.disbanded":
      return isId(payload.tournament_id)
        ? tournamentHref(payload.tournament_id, "/participants")
        : null;
    case "encounter.report_disputed":
    case "encounter.dispute_review":
    case "encounter.scheduled":
    case "encounter.soon":
    case "encounter.logs_missing":
    case "encounter.on_air":
      return isId(payload.tournament_id) && isId(payload.encounter_id)
        ? tournamentHref(payload.tournament_id, `/pregame/${payload.encounter_id}`)
        : null;
    // The phase itself is the news, and the tournament page is where both the
    // register and the check-in button live.
    case "registration.opened":
    case "registration.invite":
    case "check_in.opened":
    case "check_in.closing":
    case "tournament.reserve":
    case "tournament.tomorrow":
      return isId(payload.tournament_id) ? tournamentHref(payload.tournament_id) : null;
    case "workspace.created":
      return isId(payload.workspace_id) ? `/admin/workspaces/${payload.workspace_id}` : null;
    // The person page opens the merge dialog on the other profile, which compares the accounts that agreed with the
    // present ones. A profile nobody signed in to is said to be one, not left out.
    case "profile.merge_requested": {
      const otherAccount = payload.confirmed_by_both === true ? payload.other_auth_user_id : "none";
      return isId(payload.player_id) &&
        isId(payload.other_player_id) &&
        isId(payload.auth_user_id) &&
        (otherAccount === "none" || isId(otherAccount))
        ? `/admin/people/${payload.player_id}?merge=${payload.other_player_id}&account=${payload.auth_user_id}&merge_account=${otherAccount}`
        : null;
    }
    case "predictions.settled":
      return isId(payload.tournament_id)
        ? tournamentHref(payload.tournament_id, "/predictions")
        : null;
    // A mix captain's room: the lobby's own page, whose route takes the letter. On the platform host, like the
    // Discord DM's `PUBLIC_SITE_URL` link: the bell is read on any community's host, and a mix answers 404 on
    // another community's.
    case "mix.ban_room_opened":
    case "mix.draft_started":
      return isId(payload.custom_game_id) &&
        typeof payload.lobby === "string" &&
        /^[A-F]$/.test(payload.lobby)
        ? new URL(
            `/balancer/mix/${payload.custom_game_id}/lobby/${payload.lobby}`,
            SITE_URL_OBJ
          ).toString()
        : null;
    // The year is a path segment: only what `recapReady` accepts becomes a route.
    case "recap.ready": {
      const recap = recapReady(payload);
      return recap ? `/recap/${recap.year}` : null;
    }
    // The match they all play in, else the one player the news is about, else the tournament they share.
    case "favorite.registered":
    case "favorite.playing":
    case "favorite.live":
    case "favorite.placed": {
      if (isId(payload.encounter_id)) return `/encounters/${payload.encounter_id}`;
      const players = favoritePlayers(payload);
      if (kind !== "favorite.playing" && players?.count === 1)
        return `/users/${encodeURIComponent(getPlayerSlug(players.names[0]))}`;
      return isId(payload.tournament_id) ? tournamentHref(payload.tournament_id) : null;
    }
    // An answered invite has only a pre-formation team ID, not a tournament
    // reference. It cannot link to the unrelated post-balancer team routes.
    case "team_invite.answered":
    // Answered in the row itself.
    case "profile.duplicate":
    case "profile.merge_confirm":
    default:
      return null;
  }
}
