"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { tournamentMomentsQueryOptions } from "@/lib/tournament/insights-query";
import { findMomentRecording, momentKey } from "@/lib/tournament/moments";
import type { Tournament } from "@/types/tournament.types";

import { MomentRow, MomentRowsSkeleton } from "../../_components/MomentRow";
import { hasStreamSection } from "../../_components/tournament-section-nav";
import { useTournamentVodsQuery } from "../../_hooks/useTournamentStreams";
import { OverviewSection, SectionLink } from "./OverviewCards";

const SHOWN = 5;

/** The finished tournament's best moments; nothing when there are none or their read failed. */
export function OverviewMomentsCard({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations("stream.moments");
  const { data, isPending } = useQuery(tournamentMomentsQueryOptions(tournament));
  // The shell's own read of the past broadcasts, from its cache.
  const vodsQuery = useTournamentVodsQuery(tournament.id);

  if (isPending) {
    return (
      <OverviewSection title={t("title")}>
        <div className="@container -my-2.5">
          <MomentRowsSkeleton rows={SHOWN} />
        </div>
      </OverviewSection>
    );
  }
  if (!data?.moments.length) return null;

  const vods = vodsQuery.data?.vods ?? [];
  return (
    <OverviewSection
      title={t("title")}
      action={
        data.moments.length > SHOWN && hasStreamSection(undefined, vodsQuery.data) ? (
          <SectionLink href={`/tournaments/${tournament.slug}/stream`}>{t("all")}</SectionLink>
        ) : undefined
      }
    >
      <div className="@container -my-2.5">
        <ol className="m-0 list-none divide-y divide-[color:var(--aqt-overlay-border)] p-0">
          {data.moments.slice(0, SHOWN).map((moment) => (
            <MomentRow
              key={momentKey(moment)}
              moment={moment}
              recording={vodsQuery.isPending ? undefined : findMomentRecording(moment, vods)}
            />
          ))}
        </ol>
      </div>
    </OverviewSection>
  );
}
