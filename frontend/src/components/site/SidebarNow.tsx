"use client";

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

/** Active tournaments of the viewed scope, or of every community: live ones first, then the nearest to start. */
export function useActiveEvents(from: "scope" | "all" = "scope") {
  const scoped = useWorkspaceStore((state) =>
    from === "all"
      ? null
      : (state.hostLockedWorkspaceId ??
        (state.statsScope === "workspace" ? state.currentWorkspaceId : null))
  );
  const { data } = useQuery({
    queryKey: tournamentQueryKeys.allActive(),
    queryFn: () => tournamentService.getActive(),
    staleTime: 60_000
  });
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
 * The tournament that matters right now, by its own artwork. Silent where the page already shows it: the home feed,
 * whose feature it is, and the tournament's own pages.
 */
export function SidebarNow() {
  const t = useTranslations();
  const format = useFormatter();
  const pathname = usePathname() ?? "/";
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const events = useActiveEvents();
  const lead = events[0];
  if (!lead || pathname === "/" || pathname.startsWith(tournamentHref(lead.tournament)))
    return null;

  const { tournament, variant } = lead;
  const workspace = workspaces.find((item) => item.id === tournament.workspace_id);
  const start = new Date(tournament.start_date);
  const status = t(`common.statusBadge.${displayStatus(tournament)}`);
  const facts = [
    // `dataUpdatedAt`-free on purpose: the list refetches every minute, and a day is the unit that matters here.
    variant === "upcoming"
      ? format.dateTime(start, { day: "numeric", month: "short", timeZone: "UTC" })
      : null,
    variant === "live"
      ? tournamentSize(tournament, t)[0]
      : t("nav.activeEvents.registrations", { count: tournament.registrations_count ?? 0 })
  ].filter(Boolean);
  const picture = tournament.cover_image_url ?? tournament.logo_url;

  return (
    <div
      className="px-3 pb-3 group-data-[collapsible=icon]:px-2.5 [@media(max-height:760px)]:hidden [@media(max-height:800px)]:group-data-[collapsible=icon]:hidden"
      style={{ "--now": STATUS_COLOR[variant] } as React.CSSProperties}
    >
      <HoverPrefetchLink
        href={tournamentHref(tournament)}
        title={`${tournament.name}, ${status}`}
        className={cn(
          "group/now relative isolate flex h-[100px] flex-col [@media(max-height:800px)]:h-[84px] justify-end overflow-hidden rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card-2)] p-3 outline-hidden transition-colors",
          "hover:border-[color:color-mix(in_srgb,var(--now)_60%,transparent)] focus-visible:ring-2 focus-visible:ring-ring",
          "group-data-[collapsible=icon]:h-[60px] group-data-[collapsible=icon]:border-2 group-data-[collapsible=icon]:border-[color:color-mix(in_srgb,var(--now)_70%,transparent)] group-data-[collapsible=icon]:p-0"
        )}
      >
        {picture ? (
          <Image src={picture} alt="" fill sizes="264px" className="-z-10 object-cover" />
        ) : workspace ? (
          <span className="absolute right-3 top-3 -z-10 group-data-[collapsible=icon]:inset-0 group-data-[collapsible=icon]:grid group-data-[collapsible=icon]:place-items-center">
            <WorkspaceAvatar workspace={workspace} size={40} />
          </span>
        ) : null}
        <span className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:var(--aqt-bg)] from-15% via-[color:color-mix(in_srgb,var(--aqt-bg)_70%,transparent)] via-50% to-transparent group-data-[collapsible=icon]:hidden" />
        <span className="contents group-data-[collapsible=icon]:hidden">
          <span className="flex items-center gap-1.5 text-label font-semibold text-[color:var(--now)]">
            <StatusDot pulse={variant === "live"} />
            {status}
          </span>
          <span className="mt-1 truncate font-display text-ui font-bold leading-tight text-[color:var(--aqt-fg)]">
            {tournament.name}
          </span>
          <span className="mt-0.5 truncate text-label text-[color:var(--aqt-fg-muted)]">
            {facts.join(", ")}
          </span>
        </span>
        <span className="sr-only">{`${tournament.name}, ${status}`}</span>
      </HoverPrefetchLink>
      {events.length > 1 ? (
        <HoverPrefetchLink
          href="/tournaments"
          className="mt-2 block text-caption text-[color:var(--aqt-fg-dim)] hover:text-[color:var(--aqt-fg)] group-data-[collapsible=icon]:hidden"
        >
          {t("nav.app.moreEvents", { count: events.length - 1 })}
        </HoverPrefetchLink>
      ) : null}
    </div>
  );
}
