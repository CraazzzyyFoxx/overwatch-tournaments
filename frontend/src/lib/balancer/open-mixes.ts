import type { Formatter } from "@/lib/datetime";
import type { CustomGameListItem, MixListFilter, MixListPage } from "@/services/custom-game.service";
import type { WorkspaceListItem } from "@/types/workspace.types";

/**
 * Every open mix of a workspace in one page: the directory's "now" block and the mix page's voice panel read the
 * same cache entry. Open mixes are few (each one has a host running it), so one page of the ceiling covers them.
 */
export const OPEN_MIXES: MixListFilter = { status: "open", limit: 100 };

/** Which mixes are open and how far each has got: it differs once a result is recorded or undone, or a mix closes. */
export const progressOf = (page: MixListPage): string =>
  page.items.map((game) => `${game.id}:${game.matches_count}`).join();

/**
 * Whether a community's mixes are shown among everybody's. Every community is read on its own, so this must stay small:
 * the directory (backend `_is_listed`) plus the viewer's own -- which is the switcher list itself for everyone but a
 * superuser, whose list is every workspace.
 */
export const listsMixes = (
  workspace: Pick<WorkspaceListItem, "id" | "is_hidden" | "verification_status">,
  memberOf: ReadonlySet<number>
): boolean =>
  (!workspace.is_hidden && workspace.verification_status !== "unverified") || memberOf.has(workspace.id);

const HOUR = 3_600_000;

/** An open mix nothing has happened in for this long was left open by mistake. */
const ABANDONED_AFTER = 48 * HOUR;

/**
 * A signup is often opened days ahead of its evening, and signing up leaves no date on the row, so a mix that has not
 * formed a team yet is kept this long.
 */
const SIGNUP_KEPT = 7 * 24 * HOUR;

/**
 * Whether an open mix is really over: its host never closed it. A mix with a start time waits for it, however long ago
 * it was created.
 *
 * shortcut: a row dates a result, a balance and the creation, not a signup or a match's start, so teams made two days
 * ahead read as abandoned until their first result; put a last-activity date on the list read if hosts prepare that early
 */
export function isAbandoned(game: CustomGameListItem, now: number): boolean {
  const balanced = game.lobbies.map((lobby) => lobby.balanced_at);
  const last = Math.max(
    ...[game.created_at, game.starts_at, game.last_match_at, ...balanced].map((date) => (date ? Date.parse(date) : 0))
  );
  const gathering =
    !game.starts_at &&
    game.self_signup !== "closed" &&
    game.matches_count === 0 &&
    balanced.every((date) => date === null);
  return now - last > (gathering ? SIGNUP_KEPT : ABANDONED_AFTER);
}

/** A mix's start in the reader's own time zone. */
export const startText = (format: Formatter, startsAt: string): string =>
  format.dateTime(new Date(startsAt), {
    weekday: "short",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit"
  });

/** The open mix to show first: one anybody can still join, one with a match on, the one that starts first, the newest. */
export function byUrgency(a: CustomGameListItem, b: CustomGameListItem): number {
  const urgency = (game: CustomGameListItem) =>
    (game.self_signup === "closed" ? 0 : 2) + (game.lobbies.some((lobby) => lobby.live_encounter_id != null) ? 1 : 0);
  const start = (game: CustomGameListItem) => (game.starts_at ? Date.parse(game.starts_at) : Number.MAX_VALUE);
  return urgency(b) - urgency(a) || start(a) - start(b) || b.id - a.id;
}
