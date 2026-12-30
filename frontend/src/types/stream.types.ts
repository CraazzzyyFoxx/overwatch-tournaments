/**
 * Tournament stream + link shapes.
 *
 * There is no OpenAPI type generation in this project — `src/types/*.types.ts`
 * are written by hand and kept in sync with the backend by eye. These mirror
 * `stream-service`'s `rpc.stream.tournament_streams` and
 * `rpc.stream.{tournament,encounter}_vods` responses and
 * `tournament.tournament_link`.
 */

import type { TournamentCast } from "@/types/cast.types";

export type StreamPlatform = "twitch" | "youtube" | "other";

/**
 * The team a streaming participant plays for in THIS tournament.
 *
 * Nullable for two ordinary reasons, not one: rosters may not exist yet (a
 * player streams during `check_in`, long before the balancer forms teams), and
 * an official broadcast has no team at all. Both read as "no team caption".
 *
 * `id` is load-bearing beyond display: it is the join key the bracket uses to
 * mark which slots have someone on air, so it must be the tournament team id
 * that `EncounterTeam.team_id` carries.
 */
interface StreamTeam {
  id: number;
  name: string;
}

/** The player behind a participant stream. `null` for an official broadcast. */
interface StreamStreamer {
  id: number;
  name: string;
  avatar_url: string | null;
  team: StreamTeam | null;
}

export interface StreamEntry {
  platform: StreamPlatform;
  /** Twitch login, or a human-readable channel identifier on other platforms. */
  channel: string;
  url: string;
  /**
   * Tri-state on purpose.
   *
   * `true`/`false` — the poller has live detection for this platform (Twitch)
   * and reports the current state. `null` — there IS no live detection for the
   * platform (YouTube/other), so liveness is UNKNOWN. `null` is NOT `false`:
   * an unknown channel must not render an "offline" badge, it renders no badge
   * at all (see `STREAM_STATUS_META` in `@/lib/social/stream-platform`).
   */
  live: boolean | null;
  title: string | null;
  game_name: string | null;
  viewer_count: number | null;
  /** Already sized (440x248) by the backend — no `{width}x{height}` placeholders. */
  thumbnail_url: string | null;
  /** ISO8601. */
  started_at: string | null;
  player: StreamStreamer | null;
}

export interface TournamentStreams {
  /**
   * Official broadcast links, live or not — the link itself is always worth
   * showing.
   */
  official: StreamEntry[];
  /** Participant streams — only the ones currently live. */
  participants: StreamEntry[];
  /** What the community's broadcast shows of this tournament; `null` when it shows none of it. */
  cast: TournamentCast | null;
}

/**
 * A logged map, or — when no map of the encounter has a usable log — the series start. Only in the tournament's own
 * recording: `air`, the caster put the match on air; `moment`, one he marked or the log told of.
 */
export type StreamChapterKind = "map" | "series" | "air" | "moment";

/** Where in a past broadcast a match, its map or its moment begins. */
export interface StreamChapter {
  encounter_id: number;
  /** `encounter.encounter.name`, e.g. "Team A vs Team B". */
  encounter_name: string;
  kind: StreamChapterKind;
  /** The game's position in the series, when the log is bound to a game. */
  map_position: number | null;
  /** `null` for a series chapter. */
  map_name: string | null;
  /** Of a kill streak; `null` for a moment the caster marked himself. */
  player: string | null;
  kills: number | null;
  /** Seconds into the VOD, the tournament's stream delay already applied. */
  offset_s: number;
  /** The logged match; `null` for a map without a log and for a series chapter. */
  match_id: number | null;
  /** The VOD second at which each round's match time is zero, maybe negative; empty when the log has no clock. */
  rounds: { round: number; offset_s: number }[];
  /** The game may have been paused, which its log does not record: its moments may come up to this much later. */
  pause_s: number | null;
}

interface PastBroadcast {
  url: string;
  channel: string;
  /** ISO8601, the stream start. */
  started_at: string;
  /** ISO8601, the last time the poller saw it live: the end, or about now while live. */
  ended_at: string;
  /** Never empty. */
  chapters: StreamChapter[];
}

/** A participant's past POV broadcast whose Twitch VOD still exists. */
export interface StreamVod extends PastBroadcast {
  /** Twitch video id, without the "v" prefix the player wants. */
  vod_id: string;
  player: StreamStreamer;
}

/** The recording of the tournament's own broadcast. */
export interface OfficialVod extends PastBroadcast {
  /** `null` on a platform nobody polls: `url` is then the channel, and the offsets are only told. */
  vod_id: string | null;
  player: null;
}

/** Body of the tournament's VOD read: participants only. */
export interface StreamVods {
  vods: StreamVod[];
}

/** Body of an encounter's VOD read: the tournament's own recordings first. */
export interface EncounterVods {
  vods: (OfficialVod | StreamVod)[];
}

/** A map in play, as the match page shows it. */
export interface EncounterLiveState {
  /** Catalog name; `null` when the site knows no such map. */
  map: string | null;
  /** Match time of the report, in seconds. */
  time: number;
  /** 0 before the first one. */
  round: number;
  finished: boolean;
  /** Both teams, in the order of the log. */
  sides: {
    /** `EncounterTeam.team_id`. */
    team_id: number;
    score: number;
    /** 0 on both sides when the log has no kills. */
    kills: number;
    /** Players with a full ultimate. */
    ready: string[];
  }[];
  /** The last 8 kills, the newest one last; `team_id` is the killer's. */
  feed: { at: number; team_id: number; player: string; victim: string }[];
}

/** Body of an encounter's live read. */
export interface EncounterLive {
  /** How late the state is shown, to everybody. */
  delay_s: number;
  /** How long the lobby had been silent by then. */
  silent_s: number | null;
  /** `null` while nobody has told anything, or not long enough ago. */
  state: EncounterLiveState | null;
}

/** Mirrors `TOURNAMENT_LINK_KINDS` in `backend/shared/models/tournament/link.py`. */
export type TournamentLinkKind =
  | "discord"
  | "stream"
  | "vod"
  | "bracket"
  | "rules"
  | "other";

export interface TournamentLink {
  id: number;
  tournament_id: number;
  kind: TournamentLinkKind;
  label: string | null;
  url: string;
  sort_order: number;
  is_active: boolean;
}

/**
 * Create/update payloads of `/api/v1/admin/tournament-links`.
 *
 * `id` is server-assigned and `tournament_id` is immutable once created, so the
 * update payload is a partial of the editable columns only.
 */
export interface TournamentLinkCreateInput {
  tournament_id: number;
  kind: TournamentLinkKind;
  label?: string | null;
  url: string;
  sort_order?: number;
}

export type TournamentLinkUpdateInput = Partial<
  Pick<TournamentLink, "kind" | "label" | "url" | "sort_order" | "is_active">
>;
