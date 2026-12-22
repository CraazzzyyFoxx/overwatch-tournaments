import { cache } from "react";

import { tournamentPicture } from "@/lib/tournament/art";
import catalogService from "@/services/catalog.service";
import encounterService from "@/services/encounter.service";
import type { Tournament } from "@/types/tournament.types";

/** One game's maps, read once per render and held for a day: the catalog changes with a release. */
const gameMaps = cache(async (discipline: string) => {
  const page = await catalogService
    .list(discipline, "map", { per_page: -1 }, { next: { revalidate: 86_400 } })
    .catch(() => null);
  return page?.results ?? [];
});

/** A tournament's picture: its cover, the map last played in it, a map of its game. A covered one reads nothing. */
export async function pictureOf(tournament: Tournament): Promise<string | null> {
  if (tournament.cover_image_url) return tournament.cover_image_url;
  const [latest, catalog] = await Promise.all([
    encounterService.getLatestPlayed(tournament, { next: { revalidate: 300 } }).catch(() => null),
    gameMaps(tournament.discipline)
  ]);
  return tournamentPicture(tournament, latest, catalog) ?? null;
}
