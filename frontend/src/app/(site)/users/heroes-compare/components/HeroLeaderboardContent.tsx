"use client";

import { useMemo } from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import statisticsService from "@/services/statistics.service";
import tournamentService from "@/services/tournament.service";
import { PageHero } from "@/components/site/PageHero";
import { TournamentCombobox } from "@/components/tournaments/TournamentCombobox";
import { type SearchableImageOption } from "@/components/ui/searchable-image-select";

import HeroHeader from "./HeroHeader";
import HeroRail, { RAIL_MAX_CHARACTERS } from "./HeroRail";
import { characterStatsQueryKeys } from "@/lib/characters/query-keys";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { useCatalogEntities, useCatalogSelection } from "@/hooks/useCatalogEntities";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { PageStateCard } from "@/components/ui/page-state-card";
import ProfileWidget from "@/components/profile/ProfileWidget";
import { useGameScope } from "@/hooks/useGameScope";
import { GameScopeControl } from "@/components/workspace/GameScopeControl";
import { useGameBoundParams } from "@/components/workspace/scope-pill-store";
import type { GameScopeInit } from "@/lib/site/discipline-scope";
import type { StatsScope } from "@/lib/site/stats-scope";
import { useWorkspaceStore } from "@/stores/workspace.store";

/** The URL params the page itself owns; everything else (a module's board state) is the board's. */
const PAGE_PARAMS = ["discipline", "hero_id", "tournament_id", "min_games"];
/** The URL ids of one game (the page's own params but the game): a pill pick of another game leaves them behind. */
const HERO_GAME_PARAMS = PAGE_PARAMS.filter((param) => param !== "discipline");

/**
 * The board of one character's best players: the host resolves the browsed game, checks the picked character against
 * that game's catalog, draws its head and owns the tournament scope; the game's module reads and draws the board and
 * the line under the name (`characterCompare`, `characterFacts` profile slots).
 *
 * The game comes from the site's game switcher only. Under "all games" the page shows the last game played, or the
 * first one with a board when that game has none. A game without a board, asked for by name, is told so and nothing
 * is read for it.
 */
const HeroLeaderboardContent = ({ scope, initial }: Readonly<{ scope: StatsScope; initial: GameScopeInit }>) => {
  const t = useTranslations();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const chosenHeroId = searchParams.get("hero_id") ? Number(searchParams.get("hero_id")) : undefined;
  const tournamentId = searchParams.get("tournament_id")
    ? Number(searchParams.get("tournament_id"))
    : undefined;

  const updateParams = (updates: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value === undefined || value === null) {
        params.delete(key);
      } else {
        params.set(key, String(value));
      }
    }
    router.replace(`${pathname}?${params.toString()}`);
  };

  // The server's inputs drive the first render, so what it draws is what the browser hydrates.
  const gameScope = useGameScope({ pageClass: "single", initial });
  useGameBoundParams(HERO_GAME_PARAMS);
  const picked = gameScope.resolution?.game;
  const boards = gameScope.games?.filter((entry) => entry.enabled && entry.capabilities.character_leaderboard) ?? [];
  const hasBoard = boards.some((entry) => entry.code === gameScope.game);
  // Nobody asked for this game: it is only the last one played, or the first of the list.
  const unasked = picked?.kind === "game" && (picked.source === "last" || picked.source === "default");
  const discipline = hasBoard ? gameScope.game : unasked ? (boards[0]?.code ?? null) : null;
  const heroesQuery = useCatalogEntities(discipline, "character");
  // Nobody chosen: the area's most played character, so the page opens on a ranking and not on a prompt.
  const mostPlayed = useQuery({
    queryKey: characterStatsQueryKeys.playtime(gameScope.axis, discipline ?? "", { userId: "all", tournamentId: null, perPage: 1 }),
    queryFn: ({ signal }) =>
      statisticsService.getCharacterPlaytime(discipline as string, { axis: gameScope.axis, perPage: 1, signal }),
    enabled: chosenHeroId === undefined && discipline !== null,
    staleTime: 5 * 60_000,
    meta: { suppressErrorToast: true }
  });
  const heroId = chosenHeroId ?? mostPlayed.data?.results[0]?.entity.id;
  // The id comes from the URL: it must belong to this game's catalog before its statistics are requested (§3.4).
  // The list the rail is drawn from answers for its own characters; only an id it lacks is asked about.
  const listed = heroesQuery.data?.find((hero) => hero.id === heroId);
  const heroSelection = useCatalogSelection(discipline, "character", heroId, { enabled: listed === undefined });
  const heroInvalid = heroSelection.status === "invalid";

  const currentWorkspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const pickerWorkspaceId = scope === "all" ? "all" : currentWorkspaceId;
  const tournamentsQuery = useQuery({
    queryKey: tournamentQueryKeys.selectOptions(pickerWorkspaceId),
    queryFn: () => tournamentService.getAll(pickerWorkspaceId),
    staleTime: 5 * 60 * 1000,
  });

  const { axis } = gameScope;
  // The same read the comparison slot waits on (`ProfileWidget`): the rail's class order and role glyphs.
  const metadataQuery = useDisciplineMetadata(axis, discipline);
  const gameName = gameScope.games?.find((entry) => entry.code === discipline)?.name ?? discipline ?? "";

  const heroOptions: SearchableImageOption[] = useMemo(
    () =>
      (heroesQuery.data ?? []).map((hero) => ({
        value: String(hero.id),
        label: hero.name,
        imageSrc: hero.image_path,
        keywords: hero.aliases,
      })),
    [heroesQuery.data]
  );
  const railHeroes =
    heroesQuery.data && heroesQuery.data.length > 0 && heroesQuery.data.length <= RAIL_MAX_CHARACTERS
      ? heroesQuery.data
      : null;

  // Only a hero CHECKED valid in this game is handed to the board: an id of another game is never read.
  const hero = listed ?? heroSelection.entity ?? undefined;
  const boardProps = { character: hero, tournamentId, axis };
  const selectHero = (id: number) => updateParams({ hero_id: id });
  const findingHero = heroId === undefined && (gameScope.resolution === null || mostPlayed.isLoading);

  if (gameScope.resolution?.game.kind === "invalid" || gameScope.resolution?.game.kind === "empty") {
    return <GameScopeControl scope={gameScope} variant="single" dropParams={HERO_GAME_PARAMS} headingLevel={1} />;
  }

  if (picked?.kind === "game" && discipline === null) {
    const other = boards[0];
    return (
      <div className="space-y-4">
        <PageHero title={t("users.heroesCompare.hero.title")} />
        <PageStateCard
          state="empty"
          title={t("users.heroesCompare.noBoard.title", {
            game: gameScope.games?.find((entry) => entry.code === picked.code)?.name ?? picked.code
          })}
          description={t("users.heroesCompare.noBoard.description")}
          onAction={other ? () => gameScope.selectTab(other.code, { dropParams: HERO_GAME_PARAMS }) : undefined}
          actionLabel={other ? t("users.heroesCompare.noBoard.open", { game: other.name }) : undefined}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <HeroHeader
        hero={hero}
        loading={findingHero || (heroId !== undefined && !hero && heroSelection.status === "loading")}
        options={heroOptions}
        ontology={metadataQuery.data}
        onSelect={selectHero}
        facts={
          hero && discipline ? (
            <ProfileWidget axis={axis} discipline={discipline} slot="characterFacts" props={boardProps} fallback={null} />
          ) : null
        }
      />

      {railHeroes ? (
        <HeroRail heroes={railHeroes} selectedId={heroId} ontology={metadataQuery.data} onSelect={selectHero} />
      ) : heroesQuery.isLoading ? (
        <Skeleton className="h-11 w-full rounded-lg" />
      ) : null}

      {hero && discipline ? (
        <ProfileWidget
          axis={axis}
          discipline={discipline}
          slot="characterCompare"
          props={{
            ...boardProps,
            filterSlot: (
              <TournamentCombobox
                tournaments={tournamentsQuery.data?.results ?? []}
                value={tournamentId}
                onValueChange={(id) => updateParams({ tournament_id: id })}
                ariaLabel={t("users.heroesCompare.filters.tournamentScope")}
                isLoading={tournamentsQuery.isLoading}
                disabled={tournamentsQuery.isLoading || tournamentsQuery.isError}
                size="sm"
                triggerClassName="w-auto max-w-full max-sm:flex-1 sm:max-w-56"
              />
            )
          }}
          fallback={
            <PageStateCard
              state="empty"
              title={gameName}
              description={t("common.discipline.widgetUnsupported")}
            />
          }
        />
      ) : heroSelection.status === "error" ? (
        <PageStateCard
          state="error"
          title={t("users.heroesCompare.invalidHero.checkFailed")}
          error={heroSelection.error}
          onAction={heroSelection.refetch}
          actionLabel={t("common.retry")}
        />
      ) : heroInvalid ? (
        <PageStateCard
          state="error"
          title={t("users.heroesCompare.invalidHero.title")}
          description={t("users.heroesCompare.invalidHero.description", { game: gameName })}
        />
      ) : heroId === undefined && !findingHero ? (
        // Nobody has played anyone here yet, unless the read of who is played most failed: then the pick is the reader's.
        <PageStateCard
          state="empty"
          title={mostPlayed.isError ? t("users.heroesCompare.filters.selectHero") : t("users.heroesCompare.nobodyPlayed.title")}
          description={
            mostPlayed.isError ? t("users.heroesCompare.selectHeroPrompt") : t("users.heroesCompare.nobodyPlayed.description")
          }
        />
      ) : (
        // The board's frame while the character is found or its id checked (the module's skeleton is out of the page's
        // reach, zone Z6).
        <Card role="status" aria-busy="true" className="overflow-hidden">
          <span className="sr-only">{t("common.loading")}</span>
          <div className="flex gap-2 border-b border-[color:var(--aqt-border)] px-4 py-3">
            <Skeleton className="h-8 w-52" />
            <Skeleton className="h-8 w-40" />
          </div>
          {Array.from({ length: 15 }, (_, row) => (
            <div key={row} className="flex h-12 items-center border-b border-[color:var(--aqt-border)] px-4">
              <Skeleton className="h-4 w-full" />
            </div>
          ))}
        </Card>
      )}
    </div>
  );
};

export default HeroLeaderboardContent;
