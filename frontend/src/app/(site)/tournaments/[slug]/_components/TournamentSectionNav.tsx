"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Calendar,
  ClipboardList,
  LayoutDashboard,
  LayoutGrid,
  ListOrdered,
  Map as MapIcon,
  Radio,
  Scale,
  Table as TableIcon,
  Target,
  Users
} from "lucide-react";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { useStuck } from "@/hooks/useStuck";
import { cn } from "@/lib/utils";
import type { StageSummary, TournamentDisplayStatus } from "@/types/tournament.types";

import {
  buildTournamentSectionNav,
  observeTournamentRail,
  scrollTournamentRail,
  type TournamentRailScrollState,
  type TournamentSectionId
} from "./tournament-section-nav";

const icons: Record<TournamentSectionId, React.ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  bracket: LayoutGrid,
  ranking: ListOrdered,
  table: TableIcon,
  teams: Users,
  matches: Calendar,
  maps: MapIcon,
  stats: BarChart3,
  predictions: Target,
  stream: Radio,
  rules: Scale,
  participants: ClipboardList
};

const initialRailState: TournamentRailScrollState = {
  hasOverflow: false,
  canScrollPrevious: false,
  canScrollNext: false
};

/**
 * One rail tab, a link or a locked button alike. On a locked `Button` these
 * win over the primitive's box through `cn`: the rail, not the button, sets
 * the tab's geometry (44px row, 2px bottom bar sitting on the rail's rule).
 */
const NAV_ITEM =
  "relative inline-flex min-h-11 flex-none items-center gap-2 rounded-none border-0 border-b-2 border-transparent bg-transparent px-3.25 py-2.5 -mb-px text-caption font-medium leading-none whitespace-nowrap no-underline cursor-pointer transition-colors duration-150 motion-reduce:transition-none max-sm:px-2.75 hover:bg-[color:var(--aqt-overlay-2)] focus-visible:bg-[color:var(--aqt-overlay-2)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-0 [&_svg]:size-3.5";

/** The rail's text fade, standing in for the clipped tabs on the side that can still scroll. */
const EDGE_FADE = "pointer-events-none absolute inset-y-0 z-2 w-6 to-transparent";

type TournamentSectionNavProps = {
  tournamentId: string;
  status: TournamentDisplayStatus;
  stages?: StageSummary[];
  hasTeams?: boolean;
  hasStreams?: boolean;
  /** Channels on air now, said beside the Stream tab's label; nothing at zero. */
  liveStreams?: number;
  hasRules?: boolean;
  hasMapPool?: boolean;
  hasLeaderboard?: boolean;
  hasPredictions?: boolean;
};

export default function TournamentSectionNav({
  tournamentId,
  status,
  stages = [],
  hasTeams,
  hasStreams,
  liveStreams = 0,
  hasRules,
  hasMapPool,
  hasLeaderboard,
  hasPredictions
}: Readonly<TournamentSectionNavProps>) {
  const t = useTranslations();
  const pathname = usePathname();
  const frameRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLElement>(null);
  const refreshRailRef = useRef<() => void>(() => undefined);
  const [railState, setRailState] = useState(initialRailState);
  const [stuckRef, stuck] = useStuck();
  const scrollBehavior = usePrefersReducedMotion() ? "auto" : "smooth";
  const items = useMemo(
    () =>
      buildTournamentSectionNav({
        tournamentId,
        status,
        stages,
        hasTeams,
        hasStreams,
        hasRules,
        hasMapPool,
        hasLeaderboard,
        hasPredictions,
        pathname
      }),
    [
      hasLeaderboard,
      hasMapPool,
      hasPredictions,
      hasRules,
      hasTeams,
      hasStreams,
      pathname,
      stages,
      status,
      tournamentId
    ]
  );
  const setActiveRef = (node: HTMLElement | null) => {
    activeRef.current = node;
  };

  useEffect(() => {
    const frame = frameRef.current;
    const rail = railRef.current;
    if (!frame || !rail) return;

    const observer = observeTournamentRail(rail, setRailState, {
      measurementContainer: frame
    });
    refreshRailRef.current = observer.refresh;

    return () => {
      refreshRailRef.current = () => undefined;
      observer.cleanup();
    };
  }, []);

  useEffect(() => {
    activeRef.current?.scrollIntoView({
      behavior: scrollBehavior,
      block: "nearest",
      inline: "center"
    });
    refreshRailRef.current();
  }, [items, pathname, scrollBehavior]);

  // The count widens its tab without resizing the rail, so no observer reports it.
  useEffect(() => {
    refreshRailRef.current();
  }, [liveStreams]);

  const scrollRail = (direction: -1 | 1) => {
    const rail = railRef.current;
    if (!rail) return;

    scrollTournamentRail(rail, direction, scrollBehavior);
  };

  return (
    <>
      <div ref={stuckRef} aria-hidden className="!mt-0" />
      {/* Clear over the header's picture; its own ground once the page scrolls under it. */}
      <div
        data-pinned=""
        className={cn(
          "sticky top-14 z-40 min-w-0 max-w-full pt-2 transition-colors",
          stuck && "bg-[color:var(--aqt-bg)]"
        )}
      >
        <nav
          ref={frameRef}
          className={cn(
            "grid min-w-0 max-w-full items-stretch border-b border-[color:var(--aqt-border-2)]",
            railState.hasOverflow
              ? "grid-cols-[2rem_minmax(0,1fr)_2rem]"
              : "grid-cols-[0_minmax(0,1fr)_0]"
          )}
          aria-label={t("tournamentDetail.sectionsNav")}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={cn("col-start-1 place-self-center", !railState.hasOverflow && "hidden")}
            onClick={() => scrollRail(-1)}
            aria-label={t("tournamentDetail.nav.scrollPrevious")}
            aria-hidden={!railState.hasOverflow || undefined}
            disabled={!railState.hasOverflow || !railState.canScrollPrevious}
          >
            <ArrowLeft aria-hidden="true" />
          </Button>

          <div className="relative col-start-2 min-w-0 max-w-full overflow-hidden">
            {railState.canScrollPrevious ? (
              <span
                className={cn(EDGE_FADE, "left-0 bg-linear-to-r from-[color:var(--aqt-bg)]")}
                aria-hidden="true"
              />
            ) : null}
            <TooltipProvider>
              <div
                ref={railRef}
                // A half-hidden tab is "visible" to the browser, which leaves it under the arrow when Tab lands on it.
                onFocus={(event) => event.target.scrollIntoView({ block: "nearest", inline: "nearest" })}
                className="flex w-full max-w-full scroll-px-5 gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {items.map((item) => {
                  const Icon = icons[item.id];
                  const label = t(item.labelKey);
                  const onAir = item.id === "stream" ? liveStreams : 0;
                  const content = (
                    <>
                      <Icon className="shrink-0" aria-hidden="true" />
                      <span>{label}</span>
                      {item.id === "bracket" && status === "live" ? (
                        <StatusDot pulse className="text-[color:var(--aqt-status-live)]" />
                      ) : null}
                      {onAir > 0 ? (
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot pulse className="text-[color:var(--aqt-status-live)]" />
                          <span className="aqt-tnum">{onAir}</span>
                        </span>
                      ) : null}
                    </>
                  );

                  if (!item.available && item.reasonKey) {
                    const reason = t(item.reasonKey);
                    // Locked reads as unavailable at a glance, not as a shade of
                    // the grey the open tabs use; it keeps the active bar.
                    return (
                      <Tooltip key={item.id}>
                        <TooltipTrigger asChild>
                          <Button
                            ref={item.active ? setActiveRef : undefined}
                            type="button"
                            variant="ghost"
                            className={cn(
                              NAV_ITEM,
                              "cursor-not-allowed text-[color:var(--aqt-fg-faint)] opacity-50 hover:text-[color:var(--aqt-fg-muted)] focus-visible:text-[color:var(--aqt-fg-muted)]",
                              item.active && "border-b-[color:var(--aqt-teal)]"
                            )}
                            aria-current={item.active ? "page" : undefined}
                            aria-disabled={!item.available || undefined}
                            title={reason}
                            onClick={(event) => event.preventDefault()}
                          >
                            {content}
                            <span className="sr-only"> — {reason}</span>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="bottom">{reason}</TooltipContent>
                      </Tooltip>
                    );
                  }

                  return (
                    <HoverPrefetchLink
                      key={item.id}
                      ref={item.active ? setActiveRef : undefined}
                      href={item.href}
                      aria-label={
                        onAir > 0 ? `${label}, ${t("stream.page.liveCount", { count: onAir })}` : undefined
                      }
                      className={cn(
                        NAV_ITEM,
                        item.active
                          ? "border-b-[color:var(--aqt-teal)] text-[color:var(--aqt-teal)]"
                          : "text-[color:var(--aqt-fg-muted)] hover:text-[color:var(--aqt-fg)] focus-visible:text-[color:var(--aqt-fg)]"
                      )}
                      aria-current={item.active ? "page" : undefined}
                    >
                      {content}
                    </HoverPrefetchLink>
                  );
                })}
              </div>
            </TooltipProvider>
            {railState.canScrollNext ? (
              <span
                className={cn(EDGE_FADE, "right-0 bg-linear-to-l from-[color:var(--aqt-bg)]")}
                aria-hidden="true"
              />
            ) : null}
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={cn("col-start-3 place-self-center", !railState.hasOverflow && "hidden")}
            onClick={() => scrollRail(1)}
            aria-label={t("tournamentDetail.nav.scrollNext")}
            aria-hidden={!railState.hasOverflow || undefined}
            disabled={!railState.hasOverflow || !railState.canScrollNext}
          >
            <ArrowRight aria-hidden="true" />
          </Button>
        </nav>
      </div>
    </>
  );
}
