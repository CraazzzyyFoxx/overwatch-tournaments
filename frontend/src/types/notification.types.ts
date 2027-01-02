import type { Narrow, Schema } from "@/types/api";

/**
 * The inbox wire types (`GET /api/v1/notifications`, `GET /api/v1/announcements/active`).
 *
 * A row carries `kind` + a payload *snapshot*, never rendered text: the client
 * renders `t("notifications.kinds." + kind, payload)`, so a wording fix reaches
 * rows written months ago and a deleted team still reads by name. Announcements
 * are the one exception — their operator-written text lives inside the payload,
 * one entry per locale.
 */

type NotificationAudience = "user" | "workspace" | "global";

/** Operator-written announcement text, per locale, inside `payload.locales`. */
export interface AnnouncementLocaleText {
  title: string;
  body?: string | null;
}

export type NotificationItem = Narrow<
  Schema<"app.NotificationItem">,
  { audience: NotificationAudience }
>;

export type NotificationInbox = Narrow<
  Schema<"app.NotificationInboxRead">,
  { items: NotificationItem[] }
>;

export type NotificationMarkReadResult = Schema<"app.NotificationMarkReadResult">;

export type NotificationDeleteResult = Schema<"app.NotificationDeleteResult">;

/**
 * One row as the *operator* of the producing workspace sees it
 * (`GET /api/v1/admin/notifications`).
 *
 * A different question from `NotificationItem`: not "what am I being told" but
 * "what did my workspace send, to whom, and is it still live". Hence the
 * recipient — which the inbox model has no reason to carry, since there it is
 * always the caller — and no `is_read`, which is a fact about a viewer this
 * screen does not have.
 */
export type NotificationAdminItem = Schema<"app.NotificationAdminItem">;

export type NotificationRetireResult = Schema<"app.NotificationRetireResult">;

/**
 * The operator write body (`POST /api/v1/admin/announcements`).
 *
 * Flat, and deliberately so: the RPC schema is `extra="forbid"`, so a nested
 * `payload` object — the shape the row is *stored* in — is a 422 on the way in.
 * `audience` has no `"user"` member here for the reason the server schema has
 * none either: a personal notification is written by the flow that causes it,
 * from a server-resolved recipient, never from a client-supplied id.
 */
export type AnnouncementCreateBody = Required<
  Narrow<Schema<"app.AnnouncementCreate">, { locales: Partial<Record<string, AnnouncementLocaleText>> }>
>;

/**
 * Delivery groups a personal notification kind belongs to — the opt-out
 * granularity of Discord DMs. Groups rather than a switch per kind: a reader
 * who does not want match pings wants none of them. `staff` is the organizers'
 * pager; it and `invites` (a community the account played in opened registration)
 * are split further, per workspace. `favorites` (news about starred players) is the
 * only one that is off until the reader turns it on. `platform` (a community was
 * created) reaches superusers only.
 */
export type NotificationGroup =
  | "tournament"
  | "matches"
  | "team"
  | "favorites"
  | "invites"
  | "staff"
  | "platform";

/** One workspace of a group split per workspace, with its own effective switch. */
export type NotificationGroupWorkspace = Schema<"app.NotificationInviteWorkspace">;

/**
 * `GET/PUT /api/v1/notifications/preferences`.
 *
 * Read answers with EFFECTIVE values — a group the account never touched comes
 * back with its default, `true` for all but `favorites` — so the switches never have to reproduce the server's defaults.
 * `discord_linked` is what turns the "link Discord first" hint on: every switch
 * here is inert until there is an account to DM. `staff_workspaces` is empty
 * for anyone who is staff nowhere, and then the `staff` group is not offered.
 * `invite_workspaces` are the communities the account played in during the last
 * year, plus the ones it muted. `tournament_news` is not about Discord alone: once
 * the reader asks, they are told of every registration that opens in a verified
 * community, in the bell and, while `invites` is on, by the bot.
 */
export type NotificationPreferences = Schema<"app.NotificationPreferencesRead">;

/** The write body. Partial: a switch sends its own group (or workspace) and nothing else. */
export type NotificationPreferencesUpdate = Schema<"app.NotificationPreferencesUpdate">;

/**
 * `GET /api/v1/notifications/discord-dm`: whether Discord let the bot's last DM through. `checking`: one sent after a
 * refusal has not been answered yet.
 */
export type NotificationDiscordDm = Schema<"app.NotificationDiscordDmRead">;

/**
 * `GET /api/v1/admin/auth-users/{id}/notifications` — another account's DM
 * switches (effective, like the self read), the badge its bell shows, and the
 * last ten DMs actually sent. The PUT sibling answers with the same shape.
 */
export type AdminUserNotifications = Schema<"app.AdminUserNotificationsRead">;

/**
 * `GET/PUT /api/v1/workspaces/{id}/notification-config`.
 *
 * Discord snowflakes travel as strings: a channel id does not survive a
 * JSON number. `discord_guild_id` is read-only here (it is bound in the Discord
 * section), and `broadcastable_kinds` is the server's catalogue — the checkbox
 * list is rendered from it rather than from a client-side copy that would drift.
 */
export type NotificationWorkspaceConfig = Narrow<
  Schema<"app.NotificationWorkspaceConfigRead">,
  { locale: "ru" | "en" }
>;

export type NotificationWorkspaceConfigUpdate = Schema<"app.NotificationWorkspaceConfigUpdate">;
