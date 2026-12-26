"use client";

import { useTranslations } from "next-intl";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { getTournamentStatusMeta, displayStatus } from "@/lib/tournament/status";
import { pickCurrentStage } from "@/lib/tournament/stages";
import type { Tournament } from "@/types/tournament.types";
import type { WorkspaceListItem } from "@/types/workspace.types";

import { useTournamentPlayedCount } from "../_hooks/useTournamentPlayedCount";
import { useNextPhase } from "./NextPhaseChip";

/**
 * How much of it is played. Its own component, so a tournament that is not live never touches the matches' cache entry:
 * created empty here, it would keep the overview's server read out of the server render (`TournamentOverviewBoundary`).
 */
function StagePlayed({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations();
  const played = useTournamentPlayedCount(tournament);
  return played ? <>, {t("tournamentDetail.phaseFact.played", played)}</> : null;
}

/**
 * The line under the tournament's name: whose it is, when, how many play, and where it stands. Before the start that
 * is the next boundary ("Start in 12 hours"), while it is played the stage and how much of it is done; a finished
 * tournament's answer is the result right under the tabs.
 *
 * `counts` is "14 teams · 70 players", passed in only once the field is set (`hasTeamLineup`): before that the
 * overview's registration block owns the numbers, and the header repeating them would say one fact twice.
 */
export function HeroPhaseFact({
  tournament,
  dates,
  counts,
  community,
  asOf
}: Readonly<{
  tournament: Tournament;
  dates: string;
  counts: string | null;
  community: Pick<WorkspaceListItem, "name" | "slug"> | undefined;
  /** When the tournament was read: "now" for the server's render (`useNextPhase`). */
  asOf: number;
}>) {
  const t = useTranslations();
  const isLive = getTournamentStatusMeta(displayStatus(tournament)).variant === "live";
  const next = useNextPhase(tournament, asOf);
  const stage = isLive ? pickCurrentStage(tournament.stages, tournament.status) : null;

  const fact = stage
    ? { label: t("tournamentDetail.phaseFact.stage"), value: stage.name }
    : next
      ? { label: next.label, value: next.relative }
      : null;

  const parts = [
    community ? (
      <HoverPrefetchLink
        key="community"
        href={`/workspace/${community.slug}`}
        className="font-semibold text-[color:var(--aqt-fg)] transition-colors hover:text-[color:var(--aqt-teal)]"
      >
        {community.name}
      </HoverPrefetchLink>
    ) : null,
    dates,
    counts,
    fact ? (
      <span key="fact">
        {fact.label} <b className="font-semibold text-[color:var(--aqt-fg)]">{fact.value}</b>
        {stage ? <StagePlayed tournament={tournament} /> : null}
      </span>
    ) : null
  ].filter((part) => part !== null);

  return (
    // Every part carries its dot in the padding before it; the clip hides the dot of a part that starts a line.
    <p className="aqt-tnum -ms-5 mt-2 flex flex-wrap gap-y-0.5 text-ui text-[color:var(--aqt-fg-muted)] [clip-path:inset(-4px_-4px_-4px_16px)]">
      {parts.map((part, index) => (
        <span
          key={index}
          className="relative ps-5 before:absolute before:start-2 before:text-[color:var(--aqt-fg-dim)] before:content-['·']"
        >
          {part}
        </span>
      ))}
    </p>
  );
}
