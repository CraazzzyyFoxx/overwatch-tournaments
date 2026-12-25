import type { StreamChapter, StreamVod } from "@/types/stream.types";
import type { TournamentMoment } from "@/types/tournament.types";

/** How long before the first kill a recording starts playing. */
const LEAD_IN_S = 8;

/** Whose screen a recording shows; `other`: a streamer without a team (an individual Swiss), on either side. */
type MomentView = "own" | "teammate" | "opponent" | "other";

export interface MomentRecording {
  vod: StreamVod;
  chapter: StreamChapter;
  /** Second of the recording to play from, the lead-in included. */
  start: number;
  view: MomentView;
  /** The game may have been paused: the moment is then up to this many seconds later, still inside the recording. */
  pause_s: number | null;
}

/** A moment's identity across reads: one player starts one streak at a time. */
export const momentKey = (moment: TournamentMoment) =>
  `${moment.match_id}:${moment.player.user_id}:${moment.round}:${moment.t}`;

function viewOf(moment: TournamentMoment, { player }: StreamVod): MomentView {
  if (player.id === moment.player.user_id) return "own";
  if (player.team === null) return "other";
  if (player.team.id === moment.team.id) return "teammate";
  return player.team.id === moment.opponent.id ? "opponent" : "other";
}

/** The recording that caught the moment: the player's own, else a teammate's, else an opponent's. */
export function findMomentRecording(
  moment: TournamentMoment,
  vods: readonly StreamVod[]
): MomentRecording | null {
  const found: Partial<Record<MomentView, MomentRecording>> = {};
  for (const vod of vods) {
    const length = (Date.parse(vod.ended_at) - Date.parse(vod.started_at)) / 1000;
    for (const chapter of vod.chapters) {
      if (chapter.match_id !== moment.match_id) continue;
      const round = chapter.rounds.find((entry) => entry.round === moment.round);
      if (!round) continue;
      const second = round.offset_s + moment.t;
      if (second < 0 || second >= length) continue;
      const view = viewOf(moment, vod);
      found[view] ??= {
        vod,
        chapter,
        start: Math.max(0, second - LEAD_IN_S),
        view,
        pause_s: chapter.pause_s !== null && second + chapter.pause_s < length ? chapter.pause_s : null
      };
    }
  }
  return found.own ?? found.teammate ?? found.opponent ?? found.other ?? null;
}
