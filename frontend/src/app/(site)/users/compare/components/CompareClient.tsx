"use client";

import { Suspense, useEffect, useMemo } from "react";
import { useTranslations } from "next-intl";

import { MIN_HERO_SECONDS, MIN_RANKED_MAPS } from "@/app/(site)/users/compare/compare-cards";
import { CompareBoard } from "@/app/(site)/users/compare/components/CompareBoard";
import { CompareCards, CompareCardsSkeleton } from "@/app/(site)/users/compare/components/CompareCards";
import CompareFiltersPanel from "@/app/(site)/users/compare/components/CompareFiltersPanel";
import CompareStart from "@/app/(site)/users/compare/components/CompareStart";
import { useCompareSide } from "@/app/(site)/users/compare/hooks/useCompareSide";
import { useUserCompareData } from "@/app/(site)/users/compare/hooks/useUserCompareData";
import { useUserCompareSearchParams } from "@/app/(site)/users/compare/hooks/useUserCompareSearchParams";
import { UsersMissingGrid } from "@/app/(site)/users/components/shared/UsersMissingGrid";
import { DuelBackdrop } from "@/components/site/ObjectBackdrop";
import { PageHero } from "@/components/site/PageHero";
import { PageStateCard } from "@/components/ui/page-state-card";
import { GameFilterHint } from "@/components/workspace/GameFilterHint";
import { GameScopeControl } from "@/components/workspace/GameScopeControl";
import { useGameBoundParams } from "@/components/workspace/scope-pill-store";
import { compareCardLayout } from "@/disciplines/registry/compare-cards";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useGameScope } from "@/hooks/useGameScope";
import { isDivisionGridRequired } from "@/lib/api/error";
import { useFormatter } from "@/lib/datetime/client";
import { formatSeconds } from "@/lib/format";
import type { GameScopeInit } from "@/lib/site/discipline-scope";
import type { StatsScope } from "@/lib/site/stats-scope";
import { cn } from "@/lib/utils";

/** The URL ids and filters of one game: a tab or a pill pick of another game leaves them behind (spec §4.4, R5). */
const COMPARE_GAME_PARAMS = ["role", "div_min", "div_max", "tournament_id", "left_hero_id", "right_hero_id", "map_id"];

/** The compared players in the browser tab, in place of the page's own name. */
function useTabTitle(title: string | null) {
  useEffect(() => {
    if (title === null) return;
    const previous = document.title;
    document.title = [title, ...previous.split(" | ").slice(1)].join(" | ");
    return () => {
      document.title = previous;
    };
  }, [title]);
}

const PageContent = ({ scope, initial }: Readonly<{ scope: StatsScope; initial: GameScopeInit }>) => {
  const t = useTranslations();
  const format = useFormatter();
  const params = useUserCompareSearchParams();
  const auth = useAuthProfile();
  // A single page (spec §4.3): the scope's game, else `?discipline=` / the last game / the first game with local tabs.
  // The server's inputs drive the first render, so the tabs it draws are the ones the browser hydrates.
  const gameScope = useGameScope({ pageClass: "single", initial });
  useGameBoundParams(COMPARE_GAME_PARAMS);
  const discipline = gameScope.game;
  const ontology = useDisciplineMetadata(gameScope.axis, discipline).data ?? null;

  // A signed-in player opens on themselves.
  const subjectUserId = params.subjectUserId ?? auth.user?.primaryLinkedPlayer?.playerId;
  const viewerPending = subjectUserId === undefined && (auth.status === "idle" || auth.status === "loading");
  // Every change names the subject in the link: opened by somebody else, it must not turn into their own comparison.
  const update = (updates: Record<string, string | number | undefined>) =>
    params.updateParams({ user_id: subjectUserId, ...updates });

  const { isHeroScope, isTargetBaseline, targetUserId } = params;
  const data = useUserCompareData({
    isHeroScope,
    subjectUserId,
    effectiveBaseline: params.effectiveBaseline,
    targetUserId,
    role: params.role,
    divMin: params.divMin,
    divMax: params.divMax,
    tournamentId: params.tournamentId,
    leftHeroId: params.leftHeroId,
    rightHeroId: params.rightHeroId,
    mapId: params.mapId,
    scope,
    discipline,
    metadata: ontology
  });

  const subjectTag = data.nameOfPlayer(subjectUserId);
  const targetTag = data.nameOfPlayer(targetUserId);
  const fetching = data.activeLoading || data.activeRefreshing || data.selectionPending;
  // While other players' figures load, the ones still in hand belong to the previous pair.
  const settled =
    data.selectionsSettled && subjectTag !== undefined && (targetUserId === undefined || targetTag !== undefined);
  const heroData = isHeroScope && settled ? data.heroCompareQuery.data : undefined;
  const overallData = !isHeroScope && settled ? data.compareQuery.data : undefined;
  const baseline = (heroData ?? overallData)?.baseline;

  const sideOf = { discipline, scope, axis: data.workspaceId, ontology };
  const subject = useCompareSide({
    ...sideOf,
    userId: subjectUserId,
    battleTag: subjectTag,
    nameLoading: fetching && subjectTag === undefined
  });
  const target = useCompareSide({
    ...sideOf,
    userId: targetUserId,
    battleTag: targetTag,
    nameLoading: fetching && targetUserId !== undefined && targetTag === undefined
  });

  const averageName = t("users.compare.averagePlayer");
  const title =
    subject.name === undefined
      ? null
      : target.name === undefined
        ? t("users.compare.titleAverage", { name: subject.name })
        : t("users.compare.titlePair", { first: subject.name, second: target.name });
  useTabTitle(title);

  const heroOptions = useMemo(
    () => data.heroes.map((hero) => ({ value: String(hero.id), label: hero.name, imageSrc: hero.image_path })),
    [data.heroes]
  );

  const gameName = gameScope.games?.find((entry) => entry.code === discipline)?.name ?? discipline ?? "";
  // Under "all games" the page picked its game itself; the switcher in the header does not name it.
  const gameHint = gameScope.resolution?.tabs && discipline ? gameName : null;

  if (gameScope.resolution?.game.kind === "invalid" || gameScope.resolution?.game.kind === "empty") {
    return (
      <div className="aqt-player space-y-3.5">
        <GameScopeControl scope={gameScope} variant="single" dropParams={COMPARE_GAME_PARAMS} headingLevel={1} />
      </div>
    );
  }

  if (subjectUserId === undefined) {
    return (
      <div className="aqt-player space-y-5">
        <PageHero
          title={t("users.compare.title")}
          aside={
            gameHint ? (
              <GameFilterHint>{t("common.discipline.gameHint", { game: gameHint })}</GameFilterHint>
            ) : undefined
          }
        />
        {viewerPending ? <CompareCardsSkeleton /> : <CompareStart onPick={(userId) => update({ user_id: userId })} />}
      </div>
    );
  }

  /** The line under a player's name: their career, or their time on the compared character. */
  const lineOf = (side: typeof subject, seconds: number | undefined, heroId: number | undefined) => {
    if (isHeroScope) {
      if (seconds === undefined) return data.activeError ? "" : undefined;
      const on = heroId === undefined ? "any" : "character";
      return seconds < MIN_HERO_SECONDS
        ? t("users.compare.playedTooLittle", { on })
        : t("users.compare.played", { on, time: formatSeconds(format, seconds) });
    }
    if (!side.profile) return undefined;
    const career = t("users.compare.career", {
      tournaments: side.profile.tournaments_count,
      maps: side.profile.maps_total
    });
    return side.roleName ? `${side.roleName}, ${career}` : career;
  };
  const averageLine = () => {
    if (!baseline) return data.activeError ? "" : undefined;
    const people = t("users.compare.sampleSize", { count: baseline.sample_size });
    return heroData
      ? `${people}, ${t("users.compare.playedOnAverage", { time: formatSeconds(format, heroData.right_playtime_seconds) })}`
      : people;
  };
  const heroPick = (value: number | undefined, onChange: (heroId: number | undefined) => void) =>
    isHeroScope
      ? {
          value,
          onChange,
          options: heroOptions,
          loading: data.heroesQuery.isLoading,
          disabled: data.heroesQuery.isLoading || data.heroesQuery.isError
        }
      : undefined;

  const metric = (key: string) => overallData?.metrics.find((entry) => entry.key === key);
  const mapsNote = (side: "subject_value" | "baseline_value") => {
    const total = metric("maps_total")?.[side];
    return total ? t("users.compare.mapsOf", { won: metric("maps_won")?.[side] ?? 0, total }) : null;
  };
  const ranked = (metric("maps_total")?.subject_value ?? 0) >= MIN_RANKED_MAPS;
  const figureOf = (hero: typeof data.leftHero, side: typeof subject) =>
    (isHeroScope ? hero?.image_path : null) ?? side.profile?.most_played_character?.image_path ?? null;

  return (
    <>
      <DuelBackdrop figures={[figureOf(data.leftHero, subject), figureOf(data.rightHero, target)]} />
      <div className="aqt-player grid grid-cols-1 gap-5 md:pt-5">
        <header data-over-art="">
          <h1 className="sr-only">{title ?? t("users.compare.title")}</h1>
          <CompareBoard
            subject={{
              side: subject,
              line: lineOf(subject, heroData?.left_playtime_seconds, params.leftHeroId),
              onPick: (userId) => update({ user_id: userId }),
              // A new character on the left is the question "and who is better on it": the right one follows.
              hero: heroPick(params.leftHeroId, (id) => update({ left_hero_id: id, right_hero_id: id }))
            }}
            target={{
              side: target,
              line: isTargetBaseline
                ? lineOf(target, heroData?.right_playtime_seconds, params.rightHeroId)
                : averageLine(),
              onPick: (userId) =>
                update(
                  userId === undefined
                    ? { target_user_id: undefined }
                    : { target_user_id: userId, div_min: undefined, div_max: undefined }
                ),
              hero: heroPick(params.rightHeroId, (id) => update({ right_hero_id: id }))
            }}
            headToHead={baseline?.head_to_head}
          />
        </header>

        <CompareFiltersPanel
          gameHint={gameHint}
          ontology={ontology}
          scope={params.scope}
          role={params.role}
          divMin={params.divMin}
          divMax={params.divMax}
          tournamentId={params.tournamentId}
          mapId={params.mapId}
          isTargetBaseline={isTargetBaseline}
          divisionGrid={data.divisionGrid}
          maps={data.maps}
          tournaments={data.tournaments}
          isMapsLoading={data.mapsQuery.isLoading}
          isMapsError={data.mapsQuery.isError}
          isTournamentsLoading={data.tournamentsQuery.isLoading}
          isTournamentsError={data.tournamentsQuery.isError}
          updateParams={update}
        />

        {data.selectionInvalid ? (
          <PageStateCard
            state="error"
            title={t("users.compare.invalidSelection.title")}
            description={t("users.compare.invalidSelection.description", { game: gameName })}
          />
        ) : data.selectionErrors.length > 0 ? (
          <PageStateCard
            state="error"
            title={t("users.compare.invalidSelection.checkFailed")}
            error={data.selectionErrors}
            onAction={data.retrySelections}
            actionLabel={t("common.retry")}
          />
        ) : isDivisionGridRequired(data.activeError) && discipline ? (
          <UsersMissingGrid discipline={discipline} gameName={gameName} axis={data.workspaceId} />
        ) : data.activeError && !fetching ? (
          <PageStateCard
            state="error"
            title={t("users.compare.loadError")}
            error={data.activeError}
            onAction={() => void (isHeroScope ? data.heroCompareQuery : data.compareQuery).refetch()}
            actionLabel={t("common.retry")}
          />
        ) : !settled || data.activeLoading ? (
          <CompareCardsSkeleton />
        ) : data.rows.some((row) => row.subjectValue || row.baselineValue) ? (
          <div
            aria-busy={data.activeRefreshing}
            className={cn("transition-opacity", data.activeRefreshing && "opacity-70")}
          >
            {!isHeroScope && !isTargetBaseline && !ranked ? (
              <p className="mb-3 text-caption text-[color:var(--aqt-fg-muted)]">
                {t("users.compare.unranked", { count: MIN_RANKED_MAPS })}
              </p>
            ) : null}
            <CompareCards
              subjectName={subject.name ?? ""}
              baselineName={target.name ?? averageName}
              rows={data.rows}
              characterCards={isHeroScope ? compareCardLayout(discipline) : null}
              isPair={isTargetBaseline}
              ranked={ranked}
              mapsNotes={[mapsNote("subject_value"), isTargetBaseline ? mapsNote("baseline_value") : null]}
            />
          </div>
        ) : (
          <PageStateCard state="empty" title={t("users.compare.noMetrics")} />
        )}
      </div>
    </>
  );
};

const CompareClient = ({ scope, initial }: Readonly<{ scope: StatsScope; initial: GameScopeInit }>) => (
  <Suspense fallback={null}>
    <PageContent scope={scope} initial={initial} />
  </Suspense>
);

export default CompareClient;
