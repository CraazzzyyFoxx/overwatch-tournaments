import {
  AlarmClock,
  Ban,
  Bell,
  Building2,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CircleCheck,
  CircleX,
  ClipboardCheck,
  FileUp,
  Gavel,
  Hourglass,
  Megaphone,
  Merge,
  Radio,
  Snowflake,
  Star,
  Swords,
  Target,
  TriangleAlert,
  Trophy,
  UserPlus,
  Users,
  type LucideIcon
} from "lucide-react";

/**
 * Icon and accent per notification kind, shared by the bell rows and the urgent
 * card in the floating stack so one event wears one colour wherever it appears.
 *
 * The accent is an `--aqt-*` token, never a Tailwind palette colour: a branded
 * workspace re-derives these, and a `rose-500` would survive the re-theme.
 */
export const KIND_VISUAL: Record<string, readonly [LucideIcon, string]> = {
  "team_invite.received": [UserPlus, "var(--aqt-blue)"],
  "team_invite.answered": [UserPlus, "var(--aqt-blue)"],
  "registration.approved": [CircleCheck, "var(--aqt-emerald)"],
  "registration.rejected": [CircleX, "var(--aqt-rose)"],
  "registration.incomplete": [TriangleAlert, "var(--aqt-amber)"],
  "tournament.reserve": [Hourglass, "var(--aqt-blue)"],
  "team.kicked": [CircleX, "var(--aqt-rose)"],
  "team.rejected": [CircleX, "var(--aqt-rose)"],
  "team.disbanded": [CircleX, "var(--aqt-rose)"],
  "encounter.report_disputed": [TriangleAlert, "var(--aqt-amber)"],
  // An organizer decision is owed, not just a contradiction to look at: the
  // gavel separates it from the captains' own alert at a glance.
  "encounter.dispute_review": [Gavel, "var(--aqt-rose)"],
  "registration.opened": [CalendarPlus, "var(--aqt-teal)"],
  "registration.invite": [CalendarPlus, "var(--aqt-teal)"],
  // A superuser has to review the community before it is listed.
  "workspace.created": [Building2, "var(--aqt-amber)"],
  // All wait for an answer: the person's, the other sign-in's, then a superuser's.
  "profile.duplicate": [Users, "var(--aqt-amber)"],
  "profile.merge_confirm": [Users, "var(--aqt-amber)"],
  "profile.merge_requested": [Merge, "var(--aqt-amber)"],
  // Time-boxed and the reader has to act, so it wears the alert tone rather
  // than the neutral one of "registration is open".
  "check_in.opened": [ClipboardCheck, "var(--aqt-amber)"],
  // The last call: the same act, with the window about to shut.
  "check_in.closing": [ClipboardCheck, "var(--aqt-rose)"],
  "tournament.tomorrow": [CalendarDays, "var(--aqt-teal)"],
  "encounter.scheduled": [CalendarClock, "var(--aqt-blue)"],
  "encounter.soon": [AlarmClock, "var(--aqt-amber)"],
  "encounter.logs_missing": [FileUp, "var(--aqt-amber)"],
  // The teams have to hold their match for the caster, so the alert tone.
  "encounter.on_air": [Radio, "var(--aqt-amber)"],
  // A mix captain's room just opened: their turn is coming, so the alert tone.
  "mix.ban_room_opened": [Ban, "var(--aqt-amber)"],
  "mix.draft_started": [Swords, "var(--aqt-amber)"],
  "mix.soon": [AlarmClock, "var(--aqt-amber)"],
  "predictions.settled": [Target, "var(--aqt-teal)"],
  "announcement.published": [Megaphone, "var(--aqt-teal)"],
  // The winter year-in-review: the season's own snowflake, in the calm info tone.
  "recap.ready": [Snowflake, "var(--aqt-blue)"],
  // News about starred players, in the star's own colour unless the event has one.
  "favorite.registered": [Star, "var(--aqt-amber)"],
  "favorite.playing": [Swords, "var(--aqt-amber)"],
  "favorite.live": [Radio, "var(--aqt-rose)"],
  "favorite.placed": [Trophy, "var(--aqt-amber)"]
};

/** Anything the backend adds before the table does. */
export const KIND_FALLBACK: readonly [LucideIcon, string] = [Bell, "var(--aqt-fg-dim)"];

/**
 * Kinds a single click resolves: a check-in or an invite.
 * The value is the urgency rank: the floating stack shows the lowest first.
 */
export const ACTIONABLE_RANK: Record<string, number> = {
  "check_in.opened": 1,
  "check_in.closing": 1,
  "team_invite.received": 2
};

/** Both ask for the same thing: the window opened, or it is about to close. */
export function isCheckInKind(kind: string): boolean {
  return kind === "check_in.opened" || kind === "check_in.closing";
}
