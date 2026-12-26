import { getStreamStatus, streamEntryKey } from "@/lib/social/stream-platform";
import type { Translate } from "@/lib/tournament/stage-progress";
import type { StreamEntry, TournamentStreams } from "@/types/stream.types";

/** `null` is a platform nobody can check: not known to be live, so not counted. */
export const isOnAir = (entry: StreamEntry) => getStreamStatus(entry.live) === "live";

/** How many channels are live now; one listed both as official and as a participant's is one channel. */
export function onAirCount(streams: TournamentStreams | undefined): number {
  const live = [...(streams?.official ?? []), ...(streams?.participants ?? [])].filter(isOnAir);
  return new Set(live.map(streamEntryKey)).size;
}

/**
 * The watch button's text: the broadcast unless it is known to be off, else how many participants are live; `null` for
 * no button. Only Twitch says whether a channel is live, so an official YouTube broadcast always counts as watchable.
 */
export function watchLabel(streams: TournamentStreams | null | undefined, t: Translate): string | null {
  if (streams?.official.some((entry) => getStreamStatus(entry.live) !== "offline")) return t("tournamentDetail.watchStream");
  const count = streams?.participants.filter(isOnAir).length ?? 0;
  return count > 0 ? t("tournamentDetail.watchLive", { count }) : null;
}
