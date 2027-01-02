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

export interface NotificationItem {
  id: number;
  audience: NotificationAudience;
  kind: string;
  /** Snapshot fields the kind's message interpolates. Shape varies by kind. */
  payload: Record<string, unknown>;
  workspace_id: number | null;
  published_at: string;
  expires_at: string | null;
  /** Whether *this* viewer has a read mark on the row. "Read" means "dismissed". */
  is_read: boolean;
}

export interface NotificationInbox {
  items: NotificationItem[];
  unread_count: number;
  /** `null` on the last page. Opaque: parsing it means depending on the sort key. */
  next_cursor: string | null;
}

export interface NotificationMarkReadResult {
  marked: number;
  unread_count: number;
}

export interface NotificationDeleteResult {
  /** How many rows actually left this inbox. */
  deleted: number;
  unread_count: number;
}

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
export interface NotificationAdminItem {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  recipient_auth_user_id: number | null;
  /** The recipient's current username; `null` when the account is gone. */
  recipient_username: string | null;
  source_workspace_id: number | null;
  published_at: string;
  /** Set and in the past means retired: the row reaches no inbox any more. */
  expires_at: string | null;
}

export interface NotificationRetireResult {
  /** Rows that were live and now are not; a repeat call answers 0. */
  retired: number;
}

/**
 * The operator write body (`POST /api/v1/admin/announcements`).
 *
 * Flat, and deliberately so: the RPC schema is `extra="forbid"`, so a nested
 * `payload` object — the shape the row is *stored* in — is a 422 on the way in.
 * `audience` has no `"user"` member here for the reason the server schema has
 * none either: a personal notification is written by the flow that causes it,
 * from a server-resolved recipient, never from a client-supplied id.
 */
export interface AnnouncementCreateBody {
  audience: Exclude<NotificationAudience, "user">;
  /** Required for `workspace`, and rejected for `global`. */
  workspace_id: number | null;
  /** Only the locales an operator actually wrote in. */
  locales: Partial<Record<string, AnnouncementLocaleText>>;
  default_locale: string;
  href: string | null;
  /** `null` publishes now, and a future stamp schedules it. */
  published_at: string | null;
  /** `null` never expires. */
  expires_at: string | null;
}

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
export interface NotificationGroupWorkspace {
  workspace_id: number;
  name: string;
  enabled: boolean;
}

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
export interface NotificationPreferences {
  discord_dm: Record<NotificationGroup, boolean>;
  discord_linked: boolean;
  staff_workspaces: NotificationGroupWorkspace[];
  invite_workspaces: NotificationGroupWorkspace[];
  tournament_news: boolean;
}

/** The write body. Partial: a switch sends its own group (or workspace) and nothing else. */
export interface NotificationPreferencesUpdate {
  discord_dm?: Partial<Record<NotificationGroup, boolean>>;
  /** Keyed by workspace id. */
  staff_workspaces?: Record<number, boolean>;
  /** Keyed by workspace id. */
  invite_workspaces?: Record<number, boolean>;
  /** `true` also turns the `invites` group on. */
  tournament_news?: boolean;
}

/**
 * `GET /api/v1/notifications/discord-dm`: whether Discord let the bot's last DM through. `checking`: one sent after a
 * refusal has not been answered yet.
 */
export interface NotificationDiscordDm {
  state: "ok" | "blocked" | "checking";
  /** Beside `blocked`: a refused message is still worth sending, so there is something to check with. */
  can_check: boolean;
}

/** One DM handed to the bot for an account (`notification_delivery`); sends only, never skips. */
interface NotificationDeliveryItem {
  id: number;
  channel: string;
  kind: string;
  workspace_id: number | null;
  notification_id: number | null;
  created_at: string;
}

/**
 * `GET /api/v1/admin/auth-users/{id}/notifications` — another account's DM
 * switches (effective, like the self read), the badge its bell shows, and the
 * last ten DMs actually sent. The PUT sibling answers with the same shape.
 */
export interface AdminUserNotifications extends NotificationPreferences {
  unread_count: number;
  recent_deliveries: NotificationDeliveryItem[];
}

/**
 * `GET/PUT /api/v1/workspaces/{id}/notification-config`.
 *
 * Discord snowflakes travel as strings: a channel id does not survive a
 * JSON number. `discord_guild_id` is read-only here (it is bound in the Discord
 * section), and `broadcastable_kinds` is the server's catalogue — the checkbox
 * list is rendered from it rather than from a client-side copy that would drift.
 */
export interface NotificationWorkspaceConfig {
  workspace_id: number;
  discord_guild_id: string | null;
  discord_channel_id: string | null;
  /** Game code to its own channel; a game without a key posts to `discord_channel_id`. */
  discord_channels: Record<string, string>;
  locale: "ru" | "en";
  broadcast_kinds: string[];
  broadcastable_kinds: string[];
}

export interface NotificationWorkspaceConfigUpdate {
  discord_channel_id: string | null;
  /** The whole map; omitted, the server keeps the stored one. */
  discord_channels?: Record<string, string>;
  locale: "ru" | "en";
  broadcast_kinds: string[];
}
