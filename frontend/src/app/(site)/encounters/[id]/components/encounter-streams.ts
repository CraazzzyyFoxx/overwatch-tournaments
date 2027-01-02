import { duelSeats } from "@/lib/encounter/seats";
import { isEncounterCompleted } from "@/lib/encounter/status";
import { sortStreamsByAudience } from "@/lib/social/stream-platform";
import { areStreamsVisible, displayStatus } from "@/lib/tournament/status";
import { isOnAir } from "@/lib/tournament/watch";
import type { Encounter } from "@/types/encounter.types";
import type { StreamEntry, TournamentStreams } from "@/types/stream.types";

/** Whether the match page asks who is live at all: the series is not over and the tournament is being played. */
export function showsLiveStreams(encounter: Encounter): boolean {
  const { tournament } = encounter;
  return !isEncounterCompleted(encounter) && tournament != null && areStreamsVisible(displayStatus(tournament));
}

/** The players of the series' two teams who are live now, busiest first. */
export function liveStreamsOf(encounter: Encounter, streams: TournamentStreams | undefined): StreamEntry[] {
  const teams = duelSeats(encounter.teams).map((seat) => seat?.team_id);
  return sortStreamsByAudience(
    (streams?.participants ?? []).filter((entry) => {
      const team = entry.player?.team?.id;
      return team !== undefined && teams.includes(team) && isOnAir(entry);
    })
  );
}
