"use client";

import type { CSSProperties } from "react";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { tournamentSize } from "@/components/tournaments/TournamentFacts";
import Image from "@/components/ui/image";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { useFormatter } from "@/lib/datetime/client";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { displayStatus, getTournamentStatusMeta } from "@/lib/tournament/status";
import { tournamentHref } from "@/lib/tournament/url";
import { cn } from "@/lib/utils";
import tournamentService from "@/services/tournament.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

export const STATUS_COLOR = {
  live: "var(--aqt-status-live)",
  upcoming: "var(--aqt-status-upcoming)",
  finished: "var(--aqt-status-finished)"
} as const;

/** The running tournaments of the whole platform: one read behind every place that names them. */
export const useActiveTournaments = () =>
  useQuery({
    queryKey: tournamentQueryKeys.allActive(),
    queryFn: () => tournamentService.getActive(),
    staleTime: 60_000
  });

/** Active tournaments of the viewed scope, or of every community: live ones first, then the nearest to start. */
export function useActiveEvents(from: "scope" | "all" = "scope") {
  const scoped = useWorkspaceStore((state) =>
    from === "all"
      ? null
      : (state.hostLockedWorkspaceId ??
        (state.statsScope === "workspace" ? state.currentWorkspaceId : null))
  );
  const { data } = useActiveTournaments();
  return (data?.results ?? [])
    .filter((tournament) => scoped === null || tournament.workspace_id === scoped)
    .map((tournament) => ({
      tournament,
      variant: getTournamentStatusMeta(displayStatus(tournament)).variant
    }))
    .sort(
      (left, right) =>
        Number(right.variant === "live") - Number(left.variant === "live") ||
        new Date(left.tournament.start_date).getTime() -
          new Date(right.tournament.start_date).getTime()
    );
}

/**
 * The tournament that matters right now, as a poster: its artwork is the foot of the sheet, not a card on it. Silent
 * where the page already shows it: the home feed, whose feature it is, and the tournament's own pages.
 */
export function SidebarNow() {
  const t = useTranslations();
  const format = useFormatter();
  const pathname = usePathname() ?? "/";
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const lead = useActiveEvents()[0];
  if (!lead || pathname === "/" || pathname.startsWith(tournamentHref(lead.tournament)))
    return null;

  const { tournament, variant } = lead;
  const workspace = workspaces.find((item) => item.id === tournament.workspace_id);
  const start = new Date(tournament.start_date);
  const status = t(`common.statusBadge.${displayStatus(tournament)}`);
  // `dataUpdatedAt`-free on purpose: the list refetches every minute, and a day is the unit that matters here.
  const fact =
    variant === "upcoming"
      ? format.dateTime(start, { day: "numeric", month: "short", timeZone: "UTC" })
      : tournamentSize(tournament, t)[0];
  const picture = tournament.cover_image_url ?? tournament.logo_url;

  return (
    <HoverPrefetchLink
      href={tournamentHref(tournament)}
      title={`${tournament.name}, ${status}`}
      style={{ "--now": STATUS_COLOR[variant] } as CSSProperties}
      className={cn(
        // The focus is an outline: an inset ring would lie under the picture.
        "group/now relative isolate flex shrink-0 flex-col justify-end overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]",
        // The sections come first: a window too low for both keeps them.
        "group-data-[state=expanded]:-mt-3 group-data-[state=expanded]:h-[126px] group-data-[state=expanded]:px-5 group-data-[state=expanded]:pb-3.5 [@media(max-height:719px)]:group-data-[state=expanded]:hidden",
        "group-data-[collapsible=icon]:mx-2.5 group-data-[collapsible=icon]:mb-3 group-data-[collapsible=icon]:h-[60px] group-data-[collapsible=icon]:rounded-xl group-data-[collapsible=icon]:border-2 group-data-[collapsible=icon]:border-[color:color-mix(in_srgb,var(--now)_70%,transparent)] [@media(max-height:859px)]:group-data-[collapsible=icon]:hidden"
      )}
    >
      {picture ? (
        <span className="absolute inset-0 -z-10 opacity-90 transition-opacity group-hover/now:opacity-100 group-data-[state=expanded]:[mask-image:linear-gradient(to_bottom,transparent,black_42%)]">
          <Image
            src={picture}
            alt=""
            fill
            sizes="224px"
            className="object-cover object-[center_20%]"
          />
        </span>
      ) : workspace ? (
        <span className="absolute right-5 top-6 -z-10 group-data-[collapsible=icon]:inset-0 group-data-[collapsible=icon]:grid group-data-[collapsible=icon]:place-items-center">
          <WorkspaceAvatar workspace={workspace} size={40} />
        </span>
      ) : null}
      <span className="absolute inset-0 -z-10 bg-[linear-gradient(to_top,var(--aqt-card)_8%,color-mix(in_srgb,var(--aqt-card)_78%,transparent)_38%,transparent_72%)] group-data-[collapsible=icon]:hidden" />
      <span className="contents group-data-[collapsible=icon]:hidden">
        <span className="truncate font-display text-ui font-bold leading-tight text-[color:var(--aqt-fg)]">
          {tournament.name}
        </span>
        <span className="mt-1 flex items-center gap-1.5 text-label text-[color:var(--aqt-fg-muted)]">
          <span className="flex shrink-0 items-center gap-1.5 font-semibold text-[color:var(--now)]">
            <StatusDot pulse={variant === "live"} />
            {status}
          </span>
          {fact ? <span className="truncate">{fact}</span> : null}
        </span>
      </span>
      <span className="sr-only group-data-[state=expanded]:hidden">{`${tournament.name}, ${status}`}</span>
    </HoverPrefetchLink>
  );
}
