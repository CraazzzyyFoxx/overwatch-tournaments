"use client";

import type React from "react";
import { useTranslations } from "next-intl";
import { ArrowUpRight } from "lucide-react";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS, PageHero } from "@/components/site/PageHero";
import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
import type { AnalyticsHeroParts } from "@/disciplines/types";
import { useTournamentPicture } from "@/hooks/useTournamentPicture";
import { formatDateRange } from "@/lib/datetime";
import { useFormatter } from "@/lib/datetime/client";
import { stageProgress } from "@/lib/tournament/stage-progress";
import { getTournamentStatusMeta, displayStatus } from "@/lib/tournament/status";
import { primaryFormationMode } from "@/lib/tournament/flow-nodes";
import type { Tournament } from "@/types/tournament.types";

interface TournamentHeroProps {
  /** Null before a tournament is picked — the hero still renders the prompt and the pickers. */
  tournament?: Tournament | null;
  /** What the game's board contributes: the lede, its figures, its actions and its own controls. */
  parts: AnalyticsHeroParts;
  /** The tournament select, before one is resolved. */
  picker: React.ReactNode;
  /** The tournament's name as the page's title: opens the list of the others. */
  switcher: React.ReactNode;
}

/**
 * The analytics page's header, shaped like the tournament's own and over the same picture: the name (which switches
 * the tournament) with its status, one line of facts, the board's reading of the result, its figures under it all.
 */
export default function TournamentHero({ tournament, parts, picker, switcher }: Readonly<TournamentHeroProps>) {
  const t = useTranslations();
  const format = useFormatter();
  const picture = useTournamentPicture(tournament ?? undefined);
  const dates = tournament ? formatDateRange(format, tournament.start_date, tournament.end_date) : null;

  if (!tournament) {
    return (
      <PageHero
        title={<span className="text-[color:var(--aqt-fg-muted)]">{t("analytics.briefing.pickPrompt")}</span>}
        aside={picker}
      />
    );
  }

  const statusLabel = t(`common.statusBadge.${displayStatus(tournament)}`);
  const stage = stageProgress(tournament, displayStatus(tournament), t);
  const formation = primaryFormationMode(tournament);
  const facts = [
    dates,
    t("analytics.hero.formatCup"),
    formation ? t(`common.formationMode.${formation}`) : null,
    parts.counts
      ? t("tournamentDetail.header.teamsAndPlayers", {
          teams: parts.counts.teams,
          players: parts.counts.players
        })
      : null
  ].filter((fact): fact is string => fact !== null);

  return (
    <div className="grid gap-5 md:pt-5">
      <ObjectBackdrop src={picture} />
      <header data-over-art="" className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-96">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className={OBJECT_TITLE_CLASS}>{switcher}</h1>
            {/* Together, so a long name never sends the arrow to a line of its own. */}
            <span className="inline-flex items-center gap-1.5">
              <TournamentStatusPill status={getTournamentStatusMeta(displayStatus(tournament)).variant} className="shrink-0">
                {stage?.label ? `${statusLabel} · ${stage.label}` : statusLabel}
              </TournamentStatusPill>
              <HoverPrefetchLink
                href={`/tournaments/${tournament.slug}`}
                aria-label={t("users.overview.lastTournament.openTournament")}
                title={t("users.overview.lastTournament.openTournament")}
                className="inline-flex size-8 items-center justify-center rounded-lg text-[color:var(--aqt-fg-muted)] transition-colors hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-teal)] focus-visible:outline-2 focus-visible:outline-[color:var(--aqt-teal)]"
              >
                <ArrowUpRight aria-hidden className="size-4" />
              </HoverPrefetchLink>
            </span>
          </div>
          <p className="aqt-tnum mt-2 text-ui text-[color:var(--aqt-fg-muted)]">{facts.join(" · ")}</p>
          {parts.lede ? <div className="mt-2 max-w-[46rem] text-ui text-[color:var(--aqt-fg-muted)]">{parts.lede}</div> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2.5 empty:hidden">
          {parts.actions}
          {parts.controls}
        </div>
      </header>
      {parts.stats}
    </div>
  );
}
