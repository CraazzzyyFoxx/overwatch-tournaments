import { useQuery } from "@tanstack/react-query";

import { useCatalogEntities } from "@/hooks/useCatalogEntities";
import { tournamentPicture } from "@/lib/tournament/art";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import encounterService from "@/services/encounter.service";
import type { Tournament } from "@/types/tournament.types";

/**
 * A tournament's picture: its cover, the map last played in it, a map of its game. Only one without a cover reads
 * anything for it, and a failed read counts as nothing to draw from.
 *
 * ponytail: one encounter read per uncovered tournament; a last-map field on the list's own read if pages grow.
 */
export function useTournamentPicture(tournament: Tournament | undefined) {
  const covered = !tournament || Boolean(tournament.cover_image_url);
  const latest = useQuery({
    queryKey: tournamentQueryKeys.latestPlayed(tournament?.id ?? 0),
    queryFn: ({ signal }) => encounterService.getLatestPlayed(tournament as Tournament, { signal }),
    enabled: !covered,
    staleTime: 5 * 60_000
  });
  // One catalog read, shared by every uncovered tournament of the game.
  const catalog = useCatalogEntities(covered ? null : tournament.discipline, "map");
  return tournament
    ? tournamentPicture(
        tournament,
        latest.isError ? null : latest.data,
        catalog.isError ? [] : catalog.data
      )
    : undefined;
}
