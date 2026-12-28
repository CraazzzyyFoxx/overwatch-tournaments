"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "next-intl";

import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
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
 * One row from 1024px: the name is what gives way, and the tools fold to icons and menus (`PresetRunPanel`). Below that
 * the page scrolls and the bar wraps.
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
    <header className="z-20 flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/50 bg-background/90 px-4 py-2 lg:sticky lg:top-0 lg:h-13 lg:flex-nowrap backdrop-blur supports-[backdrop-filter]:bg-background/82 md:px-5">
      <Link
        href={backHref}
        aria-label={t("back")}
        title={t("back")}
        className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden />
        <span className="hidden min-[1760px]:inline">{t("back")}</span>
      </Link>
      <Separator orientation="vertical" className="h-5" />
      <div className="flex min-w-0 grow basis-56 items-center gap-2 lg:min-w-24 lg:grow-0 lg:basis-auto">
        <span className="min-w-0 truncate text-sm font-medium" title={summary.name}>
          {summary.name}
        </span>
        <TournamentStatusPill status={getTournamentStatusMeta(displayStatus(summary)).variant} className="shrink-0 lg:max-[1360px]:hidden">
          {tStatus(summary.status)}
        </TournamentStatusPill>
        {/* Host for the live "viewing now" stack (filled by BalancerPresenceStack via portal). */}
        <div id="balancer-presence-slot" className="flex shrink-0 items-center empty:hidden" />
      </div>
      {/* PresetRunPanel portals the counters and the Run controls here — this container must always exist (D30). */}
      <div id="balancer-header-slot" className="contents" />
    </header>
  );
}
