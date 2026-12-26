"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";

import { useMinuteClock } from "@/hooks/useMinuteClock";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import type { Tournament } from "@/types/tournament.types";

import { nextPhaseBoundary, phaseTitleKey } from "../_views/tournamentSchedule.model";

type PhaseInput = Pick<Tournament, "flow_nodes" | "auto_transitions_enabled">;

export type NextPhase = {
  /** "Registration closes", "Check-in starts", "Start": what happens. */
  label: string;
  /** "in 12 hours": when, relative to the viewer's clock. */
  relative: string;
  /** "Sat, Oct 24, 16:00": when, on the viewer's calendar. */
  stamp: string;
  /** The boundary itself, ISO-8601, for `<time dateTime>`. */
  at: string;
};

const STAMP = {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit"
} as const;

/**
 * The one boundary ahead of the tournament, worded once for both places that
 * quote it: the overview hero and the collapsed rail's pill. Null when nothing
 * lies ahead, so a finished tournament carries no stale promise.
 *
 * `asOf` stands in for the minute clock until hydration, so it must be the same
 * instant in the server's render and the browser's first one; without it there
 * is no next phase before hydration.
 */
export function useNextPhase(
  tournament: PhaseInput,
  asOf: number | null = null
): NextPhase | null {
  const t = useTranslations();
  const format = useFormatter();
  const now = useMinuteClock() ?? asOf;

  if (now === null) return null;
  const next = nextPhaseBoundary({ tournament, now });
  if (!next) return null;

  const at = new Date(next.at);
  const key = phaseTitleKey(next);
  const phase = key ? t(key) : next.nodeName;
  // A stage's start is "the start", its close the end — "Group stage starts" would read as a status, not as an event.
  const label =
    next.kind === "stage"
      ? t(
          next.boundary === "close"
            ? "tournamentDetail.phaseFact.ends"
            : "tournamentDetail.phaseFact.kickoff"
        )
      : t(
          next.boundary === "close"
            ? "tournamentDetail.phaseFact.closes"
            : "tournamentDetail.phaseFact.starts",
          {
            phase
          }
        );

  return {
    label,
    relative: format.relativeTime(at, now),
    stamp: format.dateTime(at, STAMP),
    at: next.at
  };
}

/**
 * The next boundary as a plain sentence in the collapsed rail, beside the title
 * and the register button, at the rail's 32px control height — "Team formation
 * closes in 1 hour", the event dropped below `xl`. The absolute stamp rides in
 * `title`, since the hero and the timeline it links to both print it.
 */
export function NextPhaseChip({
  tournament,
  href
}: Readonly<{
  tournament: PhaseInput;
  /** Where the chip leads — the overview's phase timeline. */
  href: string;
}>) {
  const next = useNextPhase(tournament);
  if (!next) return null;

  return (
    <Button asChild variant="ghost" size="sm" className="font-normal">
      <Link href={href} title={`${next.label} · ${next.stamp}`}>
        <span className="text-[color:var(--aqt-fg-muted)] max-xl:hidden">{next.label}</span>
        <span className="aqt-tnum font-semibold text-[color:var(--aqt-fg)]">{next.relative}</span>
      </Link>
    </Button>
  );
}
