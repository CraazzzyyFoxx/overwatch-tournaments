"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "next-intl";

import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Separator } from "@/components/ui/separator";
import { getTournamentStatusMeta, displayStatus } from "@/lib/tournament/status";
import type { BalancerTournamentSummary } from "@/types/balancer-admin.types";

type BalancerToolTopBarProps = {
  summary: BalancerTournamentSummary;
};

/**
 * Standalone top-bar of the balancer tool (D30) — the tool's entire shell.
 * Provides the portal hosts other balancer components rely on:
 * `#balancer-header-slot` (Run controls from PresetRunPanel, no fallback) and
 * `#balancer-presence-slot` (live viewer stack from BalancerPresenceStack).
 *
 * One row from 1024px: the name gives way first, the tournament's own status and the word beside the arrow only
 * appear once there is room. What still does not fit wraps under it, it never runs off the edge.
 */
export function BalancerToolTopBar({ summary }: Readonly<BalancerToolTopBarProps>) {
  const t = useTranslations("balancerTool.topBar");
  const tStatus = useTranslations("common.statusBadge");
  const searchParams = useSearchParams();
  const returnTo = searchParams.get("return");
  // Only trust internal paths from `?return=` (e.g. the creation wizard);
  // protocol-relative `//host` would be an open redirect — reject it too.
  const backHref =
    returnTo?.startsWith("/") && !returnTo.startsWith("//")
      ? returnTo
      : `/admin/tournaments/${summary.id}/teams/roster`;

  return (
    <header className="sticky top-0 z-20 flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/50 bg-background/90 px-3 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/82 md:px-4">
      <Button asChild variant="ghost" size="sm" className="shrink-0 px-2">
        <Link href={backHref} aria-label={t("back")} title={t("back")}>
          <ArrowLeft aria-hidden />
          <span className="hidden 2xl:inline">{t("back")}</span>
        </Link>
      </Button>
      <Separator orientation="vertical" className="h-5" />
      <div className="flex min-w-24 flex-1 items-center gap-2">
        <span className="min-w-0 truncate text-body font-medium" title={summary.name}>
          {summary.name}
        </span>
        <TournamentStatusPill
          status={getTournamentStatusMeta(displayStatus(summary)).variant}
          className="hidden shrink-0 2xl:inline-flex"
        >
          {tStatus(summary.status)}
        </TournamentStatusPill>
        {/* Host for the live "viewing now" stack (filled by BalancerPresenceStack via portal). */}
        <div id="balancer-presence-slot" className="flex shrink-0 items-center empty:hidden" />
      </div>
      {/* PresetRunPanel portals the Run controls here — this container must always exist (D30). */}
      <div id="balancer-header-slot" className="flex min-w-0 flex-wrap items-center gap-2" />
    </header>
  );
}
