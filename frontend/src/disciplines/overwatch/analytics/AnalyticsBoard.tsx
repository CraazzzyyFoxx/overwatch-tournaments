"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, CircleHelp } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { PageStateCard } from "@/components/ui/page-state-card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import type { SlotProps } from "@/disciplines/types";
import { analyticsQueryKeys } from "@/lib/analytics/query-keys";
import analyticsService from "@/services/analytics.service";

import { getPreferredAnalyticsAlgorithmId, sortAnalyticsAlgorithms } from "./analytics.helpers";
import KpiStats, { KpiStatsSkeleton } from "./components/KpiStats";
import MasterDetail from "./components/MasterDetail";
import OrganizerTools from "./components/OrganizerTools";
import { type StandingsMode } from "./components/StandingsList";
import VerdictLede from "./components/VerdictLede";
import { useAnalyticsViewModel } from "./useAnalyticsViewModel";

function parseId(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** The board's first paint: its toolbar row, then the standings list beside the team panel. */
function AnalyticsBoardSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <Skeleton className="h-8 w-72 max-w-full rounded-lg" />
        <Skeleton className="h-8 w-28 rounded-lg" />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(21rem,1fr)]">
        <Card className="space-y-px overflow-hidden">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-[3.75rem] rounded-none" />
          ))}
        </Card>
        <Skeleton className="hidden h-[26rem] rounded-xl lg:block" />
      </div>
    </div>
  );
}

const GUIDE_TERMS = ["verdict", "moves", "confidence", "algorithm"] as const;

/** What the page compares and what its words mean, in a card beside the link that opens it. */
function Guide() {
  const t = useTranslations("analytics.howItWorks");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="link" size="inline" className="gap-1 align-bottom">
          <CircleHelp aria-hidden />
          {t("open")}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={16}
        aria-label={t("open")}
        className="max-h-(--radix-popover-content-available-height) w-104 max-w-[calc(100vw-2rem)] overflow-y-auto text-body text-[color:var(--aqt-fg-muted)]"
      >
        <p>{t("intro")}</p>
        {/* On a phone a term runs into its text: a column of its own leaves the text four words wide. */}
        <dl className="mt-3.5 grid gap-x-4 gap-y-2.5 sm:grid-cols-[auto_minmax(0,1fr)]">
          {GUIDE_TERMS.map((term) => (
            <div key={term} className="sm:contents">
              <dt className="inline font-semibold text-[color:var(--aqt-fg)] max-sm:after:content-['.']">
                {t(`${term}.term`)}
              </dt>{" "}
              <dd className="inline">{t(`${term}.text`)}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3.5 text-caption text-[color:var(--aqt-fg-dim)]">{t("foot")}</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Overwatch's tournament analytics board (the `analytics` slot): the ranking-algorithm choice (`?algorithm=`), the
 * v1 shift result plus the permission-gated v2 ML reads, and what the page shows from them — the verdict and the
 * figures in the host's hero, the standings beside the team/player panel below it. Every read is keyed by this
 * tournament (and owner workspace), with no placeholder: another tournament's algorithms or result never stand in
 * while this one's load, and the result is not requested until this tournament's own algorithm list has confirmed
 * the chosen id.
 */
export default function AnalyticsBoard({
  tournamentId,
  workspaceId,
  metadata,
  tournamentGrid,
  canReadV2,
  canUpdate,
  canSeeFlags,
  ended,
  hero
}: Readonly<SlotProps["analytics"]>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const t = useTranslations();

  const algorithmId = parseId(searchParams.get("algorithm"));

  const algorithmsQuery = useQuery({
    // Per tournament: each list carries that tournament's `has_data`, which picks the default.
    queryKey: analyticsQueryKeys.algorithms(tournamentId),
    queryFn: ({ signal }) => analyticsService.getAlgorithms(tournamentId, { signal })
  });
  const algorithms = useMemo(
    () => sortAnalyticsAlgorithms(algorithmsQuery.data?.results ?? []),
    [algorithmsQuery.data?.results]
  );
  const activeAlgorithm = algorithms.find((algorithm) => algorithm.id === algorithmId) ?? null;
  const preferredAlgorithmId = getPreferredAnalyticsAlgorithmId(algorithms);

  const analyticsQuery = useQuery({
    queryKey: analyticsQueryKeys.performance(workspaceId, tournamentId, algorithmId, canSeeFlags),
    queryFn: ({ signal }) => analyticsService.getAnalytics(tournamentId, algorithmId!, workspaceId, { signal }),
    enabled: activeAlgorithm !== null
  });
  const analytics = analyticsQuery.data;

  const { data: performanceRows } = useQuery({
    queryKey: analyticsQueryKeys.performanceV2(tournamentId),
    queryFn: ({ signal }) => analyticsService.getPerformanceV2(tournamentId, undefined, { signal }),
    enabled: canReadV2
  });
  const performanceByPlayer = useMemo(
    () => new Map((performanceRows ?? []).map((row) => [row.player_id, row])),
    [performanceRows]
  );

  // Monte Carlo standings distribution — woven into the team detail (and the
  // organizer table view); gated to analytics.read viewers.
  const { data: standingsRows } = useQuery({
    queryKey: analyticsQueryKeys.standingsDistribution(tournamentId),
    queryFn: ({ signal }) => analyticsService.getStandingsDistribution(tournamentId, undefined, { signal }),
    enabled: canReadV2,
    staleTime: 60_000
  });
  const distributionByTeam = useMemo(
    () => new Map((standingsRows ?? []).map((row) => [row.team_id, row])),
    [standingsRows]
  );

  // Fan-facing view model: per-player impact, the six KPIs, the verdict. Derived from the public v1 payload (+ v2
  // impact when allowed).
  const viewModel = useAnalyticsViewModel(analytics, performanceByPlayer, canReadV2);
  // Without the flags their count is an unknown, not a zero.
  const kpis = viewModel?.kpis.filter((kpi) => canSeeFlags || kpi.id !== "watch");

  const [standingsMode, setStandingsMode] = useState<StandingsMode>("standings");

  // An absent or unknown ranking (e.g. one kept in the URL from another tournament) is replaced, without a history
  // entry, by this tournament's preferred one once its list has loaded.
  const replaceAlgorithm = algorithmsQuery.isSuccess && preferredAlgorithmId !== null && activeAlgorithm === null;
  useEffect(() => {
    if (!replaceAlgorithm) return;
    const next = new URLSearchParams(searchParams.toString());
    next.set("algorithm", String(preferredAlgorithmId));
    router.replace(`${pathname}?${next.toString()}`);
  }, [replaceAlgorithm, preferredAlgorithmId, pathname, router, searchParams]);

  const pushAlgorithm = (value: string) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set("algorithm", value);
    router.push(`${pathname}?${next.toString()}`);
  };

  // A failed or empty list is told by the body alone.
  const algorithmPicker = activeAlgorithm ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="inline"
          className="group/trigger -mx-1.5 gap-1.5 px-1.5 max-md:-my-2.5 max-md:py-2.5"
        >
          <span className="font-normal">{t("analytics.briefing.algorithm")}</span>{" "}
          <span className="text-[color:var(--aqt-fg)]">{activeAlgorithm.name}</span>
          <ChevronDown aria-hidden className={triggerChevronClass} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={String(activeAlgorithm.id)} onValueChange={pushAlgorithm}>
          {algorithms.map((item) => (
            <DropdownMenuRadioItem key={item.id} value={String(item.id)}>
              {item.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : algorithmsQuery.isPending || replaceAlgorithm ? (
    <span role="status">
      <span className="sr-only">{t("analytics.briefing.loadingAlgorithms")}</span>
      <Skeleton aria-hidden className="h-4 w-36" />
    </span>
  ) : null;

  // One body per state, in priority order: a failed read outranks a pending one so a retry is offered instead of a
  // skeleton that will never resolve.
  const renderBody = () => {
    if (algorithmsQuery.isError) {
      return (
        <PageStateCard
          state="error"
          title={t("analytics.page.unavailable")}
          error={algorithmsQuery.error}
          onAction={() => void algorithmsQuery.refetch()}
        />
      );
    }
    if (algorithmsQuery.isPending || replaceAlgorithm) return <AnalyticsBoardSkeleton />;
    if (activeAlgorithm === null) {
      return (
        <PageStateCard
          state="empty"
          title={t("analytics.page.chooseParams")}
          description={t("analytics.page.chooseParamsDesc")}
        />
      );
    }
    if (analyticsQuery.isError) {
      return (
        <PageStateCard
          state="error"
          title={t("analytics.page.unavailable")}
          error={analyticsQuery.error}
          onAction={() => void analyticsQuery.refetch()}
        />
      );
    }
    if (!analytics || !viewModel) return <AnalyticsBoardSkeleton />;
    if (analytics.teams.length === 0) {
      return (
        <PageStateCard
          state="empty"
          title={t("analytics.page.noTeams")}
          description={t("analytics.page.noTeamsDesc")}
        />
      );
    }
    return (
      <MasterDetail
        key={`${tournamentId}-${algorithmId}`}
        tournamentId={tournamentId}
        teams={viewModel.teams}
        canReadV2={canReadV2}
        canSeeFlags={canSeeFlags}
        ended={ended}
        showGroups={viewModel.groupCount > 1}
        mode={standingsMode}
        onModeChange={setStandingsMode}
        performanceByPlayer={performanceByPlayer}
        distributionByTeam={distributionByTeam}
        ontology={metadata}
        tournamentGrid={tournamentGrid}
      />
    );
  };

  // The figures keep their footprint while this ranking's result loads, so the hero does not grow when they land.
  const loadingResult = activeAlgorithm !== null && !analyticsQuery.isError && !viewModel;

  return (
    <>
      {hero({
        counts:
          analytics && viewModel
            ? { teams: analytics.summary.total_teams, players: analytics.summary.total_players }
            : null,
        lede: (
          <>
            {viewModel ? <VerdictLede verdict={viewModel.verdict} /> : null} <Guide />
          </>
        ),
        stats: kpis ? <KpiStats kpis={kpis} /> : loadingResult ? <KpiStatsSkeleton /> : undefined,
        controls: algorithmPicker
      })}
      {canUpdate ? <OrganizerTools tournamentId={tournamentId} workspaceId={workspaceId} /> : null}
      {renderBody()}
    </>
  );
}
