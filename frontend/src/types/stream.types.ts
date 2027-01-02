import type { Narrow, Schema } from "@/types/api";

export type StreamPlatform = "twitch" | "youtube" | "other";

/** The player behind a participant stream. `null` for an official broadcast. */
type StreamStreamer = Schema<"stream.StreamPlayerRead">;

export type StreamEntry = Schema<"stream.StreamEntryRead">;

export type TournamentStreams = Schema<"stream.TournamentStreamsRead">;

/**
 * A logged map, or — when no map of the encounter has a usable log — the series start. Only in the tournament's own
 * recording: `air`, the caster put the match on air; `moment`, one he marked or the log told of.
 */
export type StreamChapterKind = "map" | "series" | "air" | "moment";

/** Where in a past broadcast a match, its map or its moment begins. */
export type StreamChapter = Schema<"stream.StreamChapterRead">;

/** A participant's past POV broadcast whose Twitch VOD still exists: its id has no "v" prefix, which the player wants. */
export type StreamVod = Narrow<Schema<"stream.StreamVodRead">, { vod_id: string; player: StreamStreamer }>;

/** The recording of the tournament's own broadcast. Without a `vod_id` its platform is one nobody polls: `url` is then the channel. */
export type OfficialVod = Narrow<Schema<"stream.StreamVodRead">, { player: null }>;

/** Body of the tournament's VOD read: participants only. */
export type StreamVods = Narrow<Schema<"stream.StreamVodsRead">, { vods: StreamVod[] }>;

/** Body of an encounter's VOD read: the tournament's own recordings first. */
export type EncounterVods = Narrow<Schema<"stream.StreamVodsRead">, { vods: (OfficialVod | StreamVod)[] }>;

/** A map in play, as the match page shows it. */
export type EncounterLiveState = Schema<"stream.LiveMatchState">;

/** Body of an encounter's live read. */
export type EncounterLive = Schema<"stream.LiveMatchRead">;

/** Mirrors `TOURNAMENT_LINK_KINDS` in `backend/shared/models/tournament/link.py`. */
export type TournamentLinkKind =
  | "discord"
  | "stream"
  | "vod"
  | "bracket"
  | "rules"
  | "other";

export type TournamentLink = Schema<"tournament.TournamentLinkRead">;

/**
 * Create/update payloads of `/api/v1/admin/tournament-links`.
 *
 * `id` is server-assigned and `tournament_id` is immutable once created, so the
 * update payload is a partial of the editable columns only.
 */
export type TournamentLinkCreateInput = Schema<"tournament.TournamentLinkCreate">;

export type TournamentLinkUpdateInput = Schema<"tournament.TournamentLinkUpdate">;
