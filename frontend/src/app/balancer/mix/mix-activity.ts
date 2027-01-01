import type { Formatter } from "@/lib/datetime";
import { splitHandle } from "@/lib/player";
import { mapStill } from "@/lib/tournament/art";
import type { CustomGame, CustomGameListItem, MixLobbyState } from "@/services/custom-game.service";
import type { CatalogEntityRead } from "@/types/catalog.types";

/**
 * What the directory works out about a mix, apart from the components that draw it (as `pickup-stats` is for the
 * scoreboard): whether it is still going, where its lobbies stand, the day it was played and the day of the week
 * mixes usually fall on.
 */

/**
 * A mix's picture, the same on the mixes page and on its own: the map it is on, else the last one it played, else a
 * still of one of its game's maps fixed by its id. `undefined` while the catalogue it needs is out.
 */
export function mixPicture(
  mixId: number,
  currentMapId: number | null,
  lastPlayed: string | null,
  catalog: readonly CatalogEntityRead[] | undefined
): string | null | undefined {
  if (currentMapId === null && lastPlayed !== null) return lastPlayed;
  if (catalog === undefined) return undefined;
  const current = catalog.find((map) => map.id === currentMapId)?.image_path;
  return current ?? lastPlayed ?? mapStill(mixId, catalog);
}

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

/** The roster is reminded this long before the start (balancer-service `_REMINDER_LEAD`). */
const REMINDER_LEAD = 0.5 * HOUR;

/** A picker's local wall clock (or a stored ISO time) as the instant the API takes; `null` for an empty one. */
export const toInstant = (value: string): string | null => (value ? new Date(value).toISOString() : null);

export type StartState = "none" | "past" | "soon" | "ok";

/** What a start time means for the reminder: none set, already past, too close for one, or in good time. */
export function startState(value: string, now: number): StartState {
  if (!value) return "none";
  const left = Date.parse(value) - now;
  return left <= 0 ? "past" : left < REMINDER_LEAD ? "soon" : "ok";
}

/** Whether the API would refuse this start, asked as the form is sent. */
export const startPassed = (value: string): boolean => startState(value, Date.now()) === "past";

/** A mix's start in the reader's own time zone. */
export const startText = (format: Formatter, startsAt: string): string =>
  format.dateTime(new Date(startsAt), {
    weekday: "short",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit"
  });

/** Who runs the mix, without the `#tag` of their handle. */
export const hostName = (game: Pick<CustomGameListItem, "host_display_name" | "host_user_id">): string =>
  game.host_display_name ? splitHandle(game.host_display_name).name : `#${game.host_user_id}`;

/** The open mix to show first: one anybody can still join, one with a match on, the one that starts first, the newest. */
export function byUrgency(a: CustomGameListItem, b: CustomGameListItem): number {
  const urgency = (game: CustomGameListItem) =>
    (game.self_signup === "closed" ? 0 : 2) + (game.lobbies.some((lobby) => lobby.live_encounter_id != null) ? 1 : 0);
  const start = (game: CustomGameListItem) => (game.starts_at ? Date.parse(game.starts_at) : Number.MAX_VALUE);
  return urgency(b) - urgency(a) || start(a) - start(b) || b.id - a.id;
}

export type LobbyView = {
  index: number;
  state: MixLobbyState;
  /** The number of the match it is on, or of the next one. */
  match: number;
  /** The map of that match, once chosen. */
  mapId: number | null;
  /** `null` until the mix's own read says how big a team is. */
  seats: { taken: number; all: number } | null;
};

/**
 * Where every lobby stands. A directory row only knows a match on the floor and a balance; the mix's own read
 * (`detail`) adds the stages in between, the size of a team and who is seated. Players without a seat fill the idle
 * lobby they are pinned to, the rest every idle one in order, which is how many each still needs; `waiting` is who is
 * left once those are full.
 */
export function lobbyViews(
  game: CustomGameListItem,
  detail: CustomGame | undefined
): { lobbies: LobbyView[]; waiting: number } {
  const players = detail?.players ?? [];
  const all = detail?.roster_shape ? 2 * detail.roster_shape.team_size : null;
  // Where signing up lands on the bench, the bench is the queue.
  const benchPlays = game.self_signup === "benched";
  const queue = players.filter(
    (player) => player.current_lobby == null && !player.away && (benchPlays || player.participation !== "benched")
  );
  let waiting = queue.length;
  let unpinned = queue.filter((player) => player.lobby_pin == null).length;

  const lobbies = (detail ?? game).lobbies.map((lobby) => {
    const state =
      lobby.state ?? (lobby.live_encounter_id != null ? "live" : lobby.balanced_at !== null ? "ready" : "idle");
    let seats: LobbyView["seats"] = null;
    if (all !== null && state === "idle") {
      const pinned = Math.min(all, queue.filter((player) => player.lobby_pin === lobby.lobby_index).length);
      const others = Math.min(all - pinned, unpinned);
      unpinned -= others;
      waiting -= pinned + others;
      seats = { taken: pinned + others, all };
    } else if (all !== null) {
      seats = { taken: Math.min(all, players.filter((player) => player.current_lobby === lobby.lobby_index).length), all };
    }
    return {
      index: lobby.lobby_index,
      state,
      match: (lobby.matches_count ?? 0) + 1,
      mapId: lobby.next_map_id,
      seats
    };
  });
  return { lobbies, waiting };
}

type Dated = Pick<CustomGameListItem, "last_match_at" | "created_at">;

/** When a mix last had something to show: its last match, else its creation. "Newest first" is by this. */
export const playedAt = (game: Dated): number => Date.parse(game.last_match_at ?? game.created_at ?? "") || 0;

/** A mix that runs past midnight belongs to the evening it started on. */
const SMALL_HOURS = 5;
const hourOf = (date: Date, format: Formatter) =>
  Number(format.dateTime(date, { hour: "numeric", hourCycle: "h23" }));

/** The day a mix was played, by its last match in the reader's zone; the day it was created when none was. */
export function mixDay(game: Dated, format: Formatter): Date | null {
  if (!game.last_match_at) return game.created_at ? new Date(game.created_at) : null;
  const end = new Date(game.last_match_at);
  // Half a day back from the small hours is the evening before, even on the night the clocks change.
  return hourOf(end, format) < SMALL_HOURS ? new Date(end.getTime() - 12 * HOUR) : end;
}

/** Monday to Sunday: 1 January 2024 was a Monday. */
const WEEK = Array.from({ length: 7 }, (_, day) => new Date(Date.UTC(2024, 0, 1 + day)));

/** The days of the week in the reader's language, Monday first. */
export const weekdayNames = (format: Formatter): string[] =>
  WEEK.map((date) => format.dateTime(date, { weekday: "short", timeZone: "UTC" }));

export type PlayDays = {
  /** How many mixes were played on each day, Monday first. */
  counts: number[];
  /** The day they usually fall on (0 is Monday); `null` when no day stands out. */
  usual: number | null;
  /** They end in the evening or at night. */
  evening: boolean;
};

/**
 * Which day of the week mixes fall on, in the reader's own time zone. A day stands out when it is ahead of every other
 * and holds at least a third of at least five played mixes.
 */
export function playDays(games: readonly CustomGameListItem[], format: Formatter): PlayDays {
  const names = weekdayNames(format);
  const counts = names.map(() => 0);
  const evenings = names.map(() => 0);
  for (const game of games) {
    const day = game.last_match_at ? mixDay(game, format) : null;
    if (!game.last_match_at || !day) continue;
    const index = names.indexOf(format.dateTime(day, { weekday: "short" }));
    const hour = hourOf(new Date(game.last_match_at), format);
    counts[index] += 1;
    if (hour >= 18 || hour < SMALL_HOURS) evenings[index] += 1;
  }
  const played = counts.reduce((sum, count) => sum + count, 0);
  const most = Math.max(...counts);
  const standsOut = played >= 5 && most * 3 >= played && counts.filter((count) => count === most).length === 1;
  const usual = standsOut ? counts.indexOf(most) : null;
  return { counts, usual, evening: usual !== null && evenings[usual] * 3 >= most * 2 };
}
