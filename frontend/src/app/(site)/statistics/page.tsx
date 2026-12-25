import { Suspense } from "react";
import { getTranslations } from "next-intl/server";

import { PageHero } from "@/components/site/PageHero";
import { MoreLink, SectionStack } from "@/components/site/open-layout";
import { ServerGameScopeNotice } from "@/components/workspace/ServerGameScopeNotice";
import { resolveServerPageGame } from "@/lib/site/discipline-server";

import { HeroMetaSection, HeroMetaSkeleton } from "./_components/HeroMetaSection";
import { MapsSection, MapsSkeleton } from "./_components/MapsSection";
import { PlayersSection, PlayersSkeleton } from "./_components/PlayersSection";
import { RecordsSection, RecordsSkeleton } from "./_components/RecordsSection";
import { SeasonSection, SeasonSkeleton } from "./_components/SeasonSection";
import { parsePlayersParams, parseSeasonParams, type StatisticsSearch } from "./_components/statistics.model";

/**
 * The almanac: who is best (the season ranking, the all-time players table, the records) and what is played (characters, maps).
 *
 * A multi page (spec §5): the season, the players and the results-based records are every game's under "all games" and the game's
 * own under one (§6.5); characters, maps and the log-based records are one game's by nature and show only when one is
 * chosen. An invalid or empty game reads nothing. The all-time totals are the home page's, the platform's and a
 * community's alike.
 */
export default async function StatisticsPage({
  searchParams
}: Readonly<{ searchParams: Promise<StatisticsSearch> }>) {
  const [t, params] = await Promise.all([getTranslations("statistics"), searchParams]);
  const { init, resolution } = await resolveServerPageGame("multi", params.discipline);
  const page = resolution?.game ?? null;
  const boards = page?.kind === "all" || page?.kind === "game";
  const game = page?.kind === "game" ? page.code : null;
  const players = parsePlayersParams(params);
  const season = parseSeasonParams(params);
  // The main host reads across every workspace, a tenant host its own (as `skipWorkspace` does for the other reads).
  const axis = init.hostLockedWorkspaceId ?? "all";
  const urlGame = Array.isArray(params.discipline) ? params.discipline[0] : params.discipline;

  return (
    <SectionStack>
      <PageHero title={t("title")} />

      <ServerGameScopeNotice initial={init} />

      {boards ? (
        <Suspense key={`season-${game}`} fallback={<SeasonSkeleton year={season.year} />}>
          <SeasonSection discipline={game} params={season} search={params} />
        </Suspense>
      ) : null}

      {boards ? (
        <Suspense key={`players-${game}`} fallback={<PlayersSkeleton sort={players.sort} />}>
          <PlayersSection discipline={game} params={players} search={params} />
        </Suspense>
      ) : null}

      {boards ? (
        <Suspense key={`records-${game}`} fallback={<RecordsSkeleton discipline={game} />}>
          <RecordsSection discipline={game} />
        </Suspense>
      ) : null}

      {game ? (
        <Suspense key={`heroes-${game}`} fallback={<HeroMetaSkeleton />}>
          <HeroMetaSection discipline={game} axis={axis} />
        </Suspense>
      ) : null}

      {game ? (
        <Suspense key={`maps-${game}`} fallback={<MapsSkeleton />}>
          <MapsSection discipline={game} />
        </Suspense>
      ) : null}

      <MoreLink
        href={urlGame ? `/encounters?discipline=${encodeURIComponent(urlGame)}` : "/encounters"}
        className="self-start"
      >
        {t("encountersLink")}
      </MoreLink>
    </SectionStack>
  );
}
