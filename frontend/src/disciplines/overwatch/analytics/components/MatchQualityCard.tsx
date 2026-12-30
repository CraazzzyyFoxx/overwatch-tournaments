"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import TeamName from "@/components/TeamName";
import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { PageStateCard } from "@/components/ui/page-state-card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { usePermissions } from "@/hooks/usePermissions";
import { useFormatter } from "@/lib/datetime/client";
import analyticsService from "@/services/analytics.service";
import encounterService from "@/services/encounter.service";
import type { MatchQuality } from "@/types/analytics.types";
import AnomalyFlag from "@/disciplines/overwatch/analytics/components/AnomalyFlag";
import FlagAnswer from "@/disciplines/overwatch/analytics/components/FlagAnswer";
import InfoDot from "@/disciplines/overwatch/analytics/components/InfoDot";
import { analyticsQueryKeys } from "@/lib/analytics/query-keys";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { duelSeats } from "@/lib/encounter/seats";

interface MatchQualityCardProps {
  tournamentId: number;
  /** The bracket's players by id (their name in this game), so a flag (and its review) says whose it is. */
  playerNames?: ReadonlyMap<number, string>;
}

/** Quality ramp of a 0–100 score: ≥75 good, ≥50 middling, below that poor. */
function qualityTone(score: number): string {
  if (score >= 75) return "var(--aqt-up)";
  if (score >= 50) return "var(--aqt-amber)";
  return "var(--aqt-rose)";
}

/**
 * Match Quality view — one row per encounter: its quality score, the three
 * sub-scores and, for those who may review them, the anomaly flags to answer.
 */
export default function MatchQualityCard({ tournamentId, playerNames }: Readonly<MatchQualityCardProps>) {
  const { hasPermission } = usePermissions();
  const t = useTranslations();
  const format = useFormatter();
  // The global right, as the server asks for these reads: a community's own admin may lack it, so not `canSeeFlags`.
  const canReview = hasPermission("analytics.update");

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: analyticsQueryKeys.matchQuality(tournamentId, canReview),
    queryFn: () => analyticsService.getMatchQuality(tournamentId),
    staleTime: 60_000,
  });

  // Encounters so each row names its two teams instead of a raw id.
  const { data: encounters } = useQuery({
    queryKey: encounterQueryKeys.byTournament(tournamentId),
    queryFn: () => encounterService.getAll(1, "", tournamentId, -1),
    staleTime: 60_000,
  });

  const encounterById = React.useMemo(
    () => new Map((encounters?.results ?? []).map((encounter) => [encounter.id, encounter])),
    [encounters],
  );

  const rows: MatchQuality[] = React.useMemo(() => {
    if (!data) return [];
    return [...data].sort((a, b) => a.encounter_id - b.encounter_id);
  }, [data]);

  const title = t(canReview ? "analytics.matchQuality.title" : "analytics.glossary.match_quality.label");
  const whole = (value: number) => format.number(value, { maximumFractionDigits: 0 });

  if (isError) {
    return (
      <PageStateCard
        state="error"
        title={title}
        error={error}
        onAction={() => void refetch()}
      />
    );
  }

  if (!isLoading && rows.length === 0) {
    return <PageStateCard state="empty" title={title} description={t("analytics.matchQuality.noData")} />;
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center gap-1 space-y-0 pb-2">
        <CardTitle asChild>
          <h3>{title}</h3>
        </CardTitle>
        <InfoDot term="match_quality" />
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <ul aria-hidden className="divide-y divide-[color:var(--aqt-border)]">
            {[0, 1, 2].map((row) => (
              <li key={row} className="flex flex-col gap-1.5 py-2.5">
                <span className="flex items-center gap-3">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="ml-auto h-4 w-8" />
                </span>
                <Skeleton className="h-3 w-56" />
              </li>
            ))}
          </ul>
        ) : (
          <ul className="divide-y divide-[color:var(--aqt-border)]">
            {rows.map((row) => {
              const encounter = encounterById.get(row.encounter_id);
              const [one, two] = duelSeats(encounter?.teams);
              const flags = canReview ? (row.anomaly_flags ?? []) : [];
              return (
                <li key={row.encounter_id} className="flex flex-col gap-1 py-2.5">
                  <div className="flex items-center gap-3">
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-body font-medium text-[color:var(--aqt-fg)]">
                      {one && two ? (
                        <>
                          <TeamName team={{ name: one.name, image_url: one.team?.image_url }} size="xs" />
                          <span className="shrink-0 font-normal text-[color:var(--aqt-fg-dim)]">
                            {t("analytics.matchQuality.vs")}
                          </span>
                          <TeamName team={{ name: two.name, image_url: two.team?.image_url }} size="xs" />
                        </>
                      ) : (
                        <span className="truncate">
                          {encounter?.name?.trim() ||
                            t("analytics.matchQuality.encounter", { id: row.encounter_id })}
                        </span>
                      )}
                    </span>
                    <span
                      className="aqt-tnum shrink-0 text-ui font-semibold"
                      style={{ color: qualityTone(row.quality_score) }}
                    >
                      <span className="sr-only">{t("analytics.glossary.match_quality.label")} </span>
                      {whole(row.quality_score)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-caption text-[color:var(--aqt-fg-muted)]">
                      {t("analytics.matchQuality.comp")}{" "}
                      <span className="aqt-tnum text-[color:var(--aqt-fg)]">{whole(row.competitiveness)}</span>
                      <span aria-hidden className="mx-1.5 text-[color:var(--aqt-fg-dim)]">
                        ·
                      </span>
                      {t("analytics.matchQuality.pred")}{" "}
                      <span className="aqt-tnum text-[color:var(--aqt-fg)]">{whole(row.predictability)}</span>
                      <span aria-hidden className="mx-1.5 text-[color:var(--aqt-fg-dim)]">
                        ·
                      </span>
                      {t("analytics.matchQuality.skill")}{" "}
                      <span className="aqt-tnum text-[color:var(--aqt-fg)]">{whole(row.skill_balance)}</span>
                    </span>
                    {flags.length > 0 ? (
                      <span className="flex flex-wrap items-center gap-2">
                        {flags.map((flag, index) => (
                          <span
                            key={`${flag.player_id}-${flag.kind}-${index}`}
                            className="inline-flex items-center gap-1.5"
                          >
                            <AnomalyFlag kind={flag.kind} reasons={flag.reasons} score={flag.score} label="short" />
                            {playerNames?.get(flag.player_id) ? (
                              <span className="text-caption text-[color:var(--aqt-fg-muted)]">
                                {playerNames.get(flag.player_id)}
                              </span>
                            ) : null}
                            <FlagAnswer
                              tournamentId={tournamentId}
                              playerId={flag.player_id}
                              kind={flag.kind}
                              verdict={flag.verdict}
                            />
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
