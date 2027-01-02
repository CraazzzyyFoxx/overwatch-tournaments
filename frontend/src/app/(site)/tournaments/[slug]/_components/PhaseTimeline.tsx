"use client";

import { useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";

import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Separator } from "@/components/ui/separator";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { cn } from "@/lib/utils";
import type { Tournament } from "@/types/tournament.types";

import { buildTournamentSchedule, phaseTitleKey, type PhaseSegment } from "../_views/tournamentSchedule.model";

export type PhaseTimelineProps = {
  tournament: Pick<Tournament, "flow_nodes" | "auto_transitions_enabled" | "stages">;
  /** The round a stage being played is on, as the site names it ("round 1 of 5", "Semifinal"). */
  stageRound?: { nodeId: number | null | undefined; name: string } | null;
  /** Viewer clock override for deterministic tests; defaults to the minute clock. */
  now?: number;
  /** Anchor id, so the header chip can deep-link here. */
  id?: string;
  className?: string;
};

const STAMP = {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit"
} as const;

/**
 * The tournament's phase schedule as one vertical timeline: done / current /
 * upcoming, each step with its start or, for the next boundary, a countdown.
 * A stage being played says so, with its round, in place of its start; one
 * ahead that nobody gave a time says that instead.
 *
 * Everything about WHICH phases appear and which is current comes from
 * `buildTournamentSchedule`; this component only draws the segments. Times are
 * the viewer's local time — the app formatter carries their zone.
 *
 * Teal marks exactly one thing: the phase happening now. A current phase whose
 * window has closed (registration over, check-in not yet open) is drawn in the
 * neutral scale with a "closed" tag — the countdown then sits on the next phase.
 */
export function PhaseTimeline({
  tournament,
  stageRound = null,
  now: nowOverride,
  id,
  className
}: Readonly<PhaseTimelineProps>) {
  const t = useTranslations();
  const format = useFormatter();
  const clock = useMinuteClock();
  const now = nowOverride ?? clock;

  // Server render and hydration render share this branch, so they cannot
  // disagree about an instant neither of them has.
  if (now === null) return null;

  const { segments } = buildTournamentSchedule({ tournament, now });
  if (segments.length === 0) return null;

  const day = (date: Date) =>
    format.dateTime(date, { year: "numeric", month: "numeric", day: "numeric" });
  /** The start, and the end too when the window closes on the viewer's same day. */
  const stamp = (startsAt: string, endsAt: string | null) => {
    const start = new Date(startsAt);
    if (Number.isNaN(start.getTime())) return null;
    const end = endsAt === null ? null : new Date(endsAt);
    return end !== null && end > start && day(end) === day(start)
      ? format.dateTimeRange(start, end, STAMP)
      : format.dateTime(start, STAMP);
  };
  const countdown = (segment: PhaseSegment) => {
    if (segment.countdownMs === null || segment.countdownTo === null) return null;
    const relative = format.relativeTime(new Date(now + segment.countdownMs), now);
    return segment.countdownTo === "close"
      ? t("tournamentDetail.publicPages.schedule.closesRelative", { relative })
      : t("tournamentDetail.publicPages.schedule.startsRelative", { relative });
  };

  const when = (segment: PhaseSegment) => {
    if (segment.kind === "stage" && segment.state === "current") {
      return stageRound?.nodeId === segment.nodeId
        ? t("tournamentDetail.publicPages.schedule.liveRound", { round: stageRound.name })
        : t("tournamentDetail.publicPages.schedule.live");
    }
    if (segment.startsAt === null) {
      return segment.state === "upcoming" ? t("tournamentDetail.publicPages.schedule.notAnnounced") : null;
    }
    const text = stamp(segment.startsAt, segment.endsAt);
    return countdown(segment) ?? (text ? <time dateTime={segment.startsAt}>{text}</time> : null);
  };

  const isNow = (segment: PhaseSegment) => segment.state === "current" && !segment.windowClosed;
  const label = (segment: PhaseSegment) => {
    const key = phaseTitleKey(segment);
    return (
    <>
      {key ? t(key) : segment.nodeName}
      {key && segment.nodeNamed ? <Eyebrow className="ml-1.5">{segment.nodeName}</Eyebrow> : null}
      {segment.windowClosed ? (
        <Eyebrow className="ml-1.5">{t("tournamentDetail.publicPages.schedule.closed")}</Eyebrow>
      ) : null}
    </>
    );
  };

  return (
    <div id={id} className={cn("scroll-mt-28", className)}>
      <ol aria-label={t("tournamentDetail.publicPages.schedule.title")}>
        {segments.map((segment, index) => {
          const now = isNow(segment);
          const isLast = index === segments.length - 1;
          return (
            <li
              key={segment.key}
              aria-current={segment.state === "current" ? "step" : undefined}
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3"
            >
              <div className="flex flex-col items-center pt-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-2.5 shrink-0 rounded-full",
                    now
                      ? "bg-[color:var(--aqt-teal)] ring-[3px] ring-[color:var(--aqt-overlay-2)]"
                      : segment.state === "upcoming"
                        ? "border border-[color:var(--aqt-border)]"
                        : "bg-[color:var(--aqt-fg-faint)]"
                  )}
                />
                {isLast ? null : (
                  <Separator orientation="vertical" className="mt-1 h-auto flex-1" />
                )}
              </div>
              <div
                className={cn(
                  "flex min-w-0 flex-wrap items-baseline justify-between gap-x-3",
                  isLast ? "pb-0" : "pb-3"
                )}
              >
                <span
                  className={cn(
                    "text-sm",
                    now
                      ? "font-semibold text-[color:var(--aqt-teal)]"
                      : segment.state === "upcoming"
                        ? "text-[color:var(--aqt-fg-dim)]"
                        : "text-[color:var(--aqt-fg-muted)]"
                  )}
                >
                  {label(segment)}
                </span>
                <span className="aqt-tnum text-label text-[color:var(--aqt-fg-faint)]">
                  {when(segment)}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
