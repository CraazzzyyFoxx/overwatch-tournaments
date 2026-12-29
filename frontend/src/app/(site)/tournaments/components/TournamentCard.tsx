"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { useTournamentPicture } from "@/hooks/useTournamentPicture";
import { prizeAmount } from "@/lib/tournament/prizes";
import { stageProgress } from "@/lib/tournament/stage-progress";
import { getTournamentStatusMeta, displayStatus } from "@/lib/tournament/status";
import { mvpListHref, tournamentHref } from "@/lib/tournament/url";
import { formatDateRange } from "@/lib/datetime";
import { useFormatter } from "@/lib/datetime/client";
import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
import { TournamentCover } from "@/components/tournaments/TournamentCover";
import { tournamentSize } from "@/components/tournaments/TournamentFacts";
import { Progress } from "@/components/ui/progress";
import { GameLabel } from "@/components/workspace/GameLabel";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import type { Tournament } from "@/types/tournament.types";
import { primaryFormationMode } from "@/lib/tournament/flow-nodes";

/**
 * One tournament in the card view.
 *
 * Everything about the tournament is a single `<Link>`: the row view already
 * learnt that nesting interactive elements (a bracket shortcut inside a
 * card-wide target) leaves keyboard users with duplicated stops and screen
 * readers with two competing names for one object. The list of MVPs is the one
 * deep link here, beside that target and never inside it: a phone has no list
 * view to find it in. The other sub-routes stay in the list view.
 *
 * Both images are `alt=""`: the name, dates and counters directly below carry
 * every fact the picture does, so announcing the artwork adds only noise.
 */
const TournamentCard = ({
  tournament,
  games
}: {
  tournament: Tournament;
  /** Installed games by code, passed only when the list spans several games (spec §6.1). */
  games?: Map<string, DisciplineDescriptor>;
}) => {
  const t = useTranslations();
  const format = useFormatter();
  const { variant } = getTournamentStatusMeta(displayStatus(tournament));
  const isFinished = variant === "finished";
  const stage = stageProgress(tournament, displayStatus(tournament), t);
  const formation = primaryFormationMode(tournament);
  const counts = tournamentSize(tournament, t);
  // Before play the applications say how the roster fills.
  if (variant === "upcoming" && tournament.registrations_count) {
    counts.push(t("workspace.applications", { count: tournament.registrations_count }));
  }
  const picture = useTournamentPicture(tournament);
  const mvps = mvpListHref(tournament);

  return (
    <article className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] transition-colors hover:border-[color:var(--aqt-teal)] has-[a:focus-visible]:border-[color:var(--aqt-teal)]">
      <Link
        href={tournamentHref(tournament)}
        className="group flex flex-1 flex-col rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
      >
        <TournamentCover tournament={tournament} picture={picture} sizes="(max-width: 768px) 100vw, 33vw">
          {/* Status rides the cover's corner so the title keeps the card's full
              width: sharing a row with the name wrapped long titles onto three
              lines. A completed tournament gets no chip at all - the card is a
              dated record, and "COMPLETED" on three quarters of the grid is the
              least useful word on the page. The wrapper is the opaque backing the
              translucent chip tint needs over artwork we do not control. */}
          {isFinished ? null : (
            <span className="absolute right-2 top-2 z-[2] flex rounded-md bg-[color:var(--aqt-bg)]">
              <TournamentStatusPill status={variant}>
                {t(`common.statusBadge.${displayStatus(tournament)}`)}
              </TournamentStatusPill>
            </span>
          )}
        </TournamentCover>

        <div className="flex flex-1 flex-col gap-2.5 p-4">
          <h2 className="flex min-w-0 items-start gap-2 text-ui font-semibold leading-snug text-[color:var(--aqt-fg)] transition-colors group-hover:text-[color:var(--aqt-teal)]">
            <span className="line-clamp-2">{tournament.name}</span>
            {tournament.is_hidden && (
              <span className="aqt-tnum mt-0.5 shrink-0 rounded border border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-2)] px-1.5 py-px text-label font-semibold uppercase tracking-label text-[color:var(--aqt-fg-muted)]">
                {t("common.previewBadge")}
              </span>
            )}
          </h2>
          {/* Sentence case and one separator, matching the row in the list view:
              an all-caps date was the loudest line on the card. The description
              used to sit under it, on the half of the cards that have one, and
              only made the rows uneven. */}
          <p className="aqt-tnum flex flex-wrap items-center gap-x-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
            <span>{formatDateRange(format, tournament.start_date, tournament.end_date)}</span>
            {games ? (
              <>
                <span aria-hidden className="text-[color:var(--aqt-fg-dim)]">·</span>
                <GameLabel code={tournament.discipline} games={games} />
              </>
            ) : null}
            {tournament.prize_pool?.amount != null && (
              <>
                <span aria-hidden className="text-[color:var(--aqt-fg-dim)]">·</span>
                <span className="sr-only">{t("tournamentDetail.prizes.title")}</span>
                <span className="font-semibold text-[color:var(--aqt-fg)]">
                  {prizeAmount(format, tournament.prize_pool.amount, tournament.prize_pool.currency)}
                </span>
              </>
            )}
          </p>

          <div className="mt-auto flex flex-col gap-2 border-t border-[color:var(--aqt-border)] pt-3">
            <div className="flex items-baseline justify-between gap-3 text-caption">
              {/* A finished tournament has no stage left to report: "Final" at
                  100% was a bar that never moved on any completed card. The
                  counts are what still tell those cards apart. */}
              {isFinished ? null : (
                <span className="font-semibold text-[color:var(--aqt-fg-muted)]">{stage.label}</span>
              )}
              {/* `ml-auto`: the counts hold the same corner whether or not a stage
                  label shares the row, so a mixed grid scans in one column. */}
              <span className="aqt-tnum ml-auto text-[color:var(--aqt-fg-muted)]">
                {/* Nobody is in yet: how the teams will be made is what there is to say. */}
                {counts.length > 0 ? counts.join(" · ") : formation ? t(`common.formationMode.${formation}`) : null}
              </span>
            </div>
            {isFinished ? null : (
              /* The label beside it carries the stage; the bar only pictures it. */
              <Progress aria-hidden size="sm" tone={stage.tone} value={stage.pct} />
            )}
          </div>
        </div>
      </Link>
      {mvps ? (
        <HoverPrefetchLink
          href={mvps}
          aria-label={t("tournamentsList.row.mvpsAria", { name: tournament.name })}
          className="flex min-h-11 items-center justify-between gap-2 border-t border-[color:var(--aqt-border)] px-4 text-caption font-semibold text-[color:var(--aqt-fg-muted)] transition-colors hover:text-[color:var(--aqt-teal)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
        >
          {t("tournamentsList.row.mvps")}
          <ChevronRight aria-hidden className="size-4" />
        </HoverPrefetchLink>
      ) : null}
    </article>
  );
};

export default TournamentCard;
