import { canonicalDisplay } from "@/lib/player";
import type { StreamChapter, StreamVod } from "@/types/stream.types";
import type { TournamentMoment } from "@/types/tournament.types";

/** Player 1 of Alpha (10) against Beta (20), 300 s into round 1 of map 2 of series 5. */
export function makeMoment(overrides: Partial<TournamentMoment> = {}): TournamentMoment {
  return {
    match_id: 50,
    encounter_id: 5,
    map_index: 2,
    round: 1,
    t: 300,
    duration_s: 8.3,
    kills: 4,
    player: { user_id: 1, display: canonicalDisplay("yaLucky#1234") },
    team: { id: 10, name: "Alpha" },
    opponent: { id: 20, name: "Beta" },
    character: { id: 7, name: "Genji", slug: "genji", image_path: null },
    map: { id: 9, name: "Ilios", slug: "ilios", image_path: null },
    ...overrides
  };
}

/** The same map in a recording: round 1's clock is zero at second 1000. */
export function makeChapter(overrides: Partial<StreamChapter> = {}): StreamChapter {
  return {
    encounter_id: 5,
    encounter_name: "Alpha vs Beta",
    kind: "map",
    map_position: 2,
    map_name: "Ilios",
    player: null,
    kills: null,
    offset_s: 1000,
    match_id: 50,
    rounds: [{ round: 1, offset_s: 1000 }],
    pause_s: null,
    ...overrides
  };
}

/** A two-hour recording of that map. */
export function makeVod(
  vodId: string,
  player: Pick<StreamVod["player"], "id" | "team">,
  chapters: StreamChapter[] = [makeChapter()]
): StreamVod {
  return {
    vod_id: vodId,
    url: `https://www.twitch.tv/videos/${vodId}`,
    channel: vodId,
    started_at: "2026-12-20T10:00:00Z",
    ended_at: "2026-12-20T12:00:00Z",
    player: { name: `Streamer ${player.id}`, avatar_url: null, ...player },
    chapters
  };
}
