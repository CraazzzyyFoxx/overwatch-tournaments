"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { analyticsQueryKeys } from "@/lib/analytics/query-keys";
import analyticsService from "@/services/analytics.service";
import type { AnomalyVerdict } from "@/types/analytics.types";

interface FlagAnswerProps {
  tournamentId: number;
  playerId: number;
  kind: string;
  verdict?: AnomalyVerdict | null;
}

/**
 * An organizer's answer to a flag: the low-rank estimate asks what to do with the rank, every other flag whether it is
 * true. The refetch brings the estimate with the answer in it; no rank changes here.
 */
export default function FlagAnswer({ tournamentId, playerId, kind, verdict }: Readonly<FlagAnswerProps>) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const answer = useMutation({
    mutationFn: (next: AnomalyVerdict) =>
      analyticsService.submitAnomalyFeedback({
        tournament_id: tournamentId,
        player_id: playerId,
        kind,
        verdict: next
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: analyticsQueryKeys.all() }),
        queryClient.invalidateQueries({ queryKey: analyticsQueryKeys.matchQualityAll() })
      ]),
    meta: {
      errorTitle: t("analytics.matchQuality.verdictFailed"),
      errorRow: () => `${playerId}:${kind}`
    }
  });

  if (kind === "underrated") {
    return (
      <span className="flex flex-col gap-1.5">
        <span className="flex flex-wrap gap-2">
          {(["confirmed", "dismissed"] as const).map((value) => (
            <Button
              key={value}
              type="button"
              variant={verdict === value ? "accent" : "outline"}
              size="sm"
              disabled={answer.isPending}
              aria-pressed={verdict === value}
              onClick={() => answer.mutate(value)}
            >
              {t(value === "confirmed" ? "analytics.underrated.raise" : "analytics.underrated.right")}
            </Button>
          ))}
        </span>
        {verdict === "confirmed" ? (
          <span role="status" className="text-caption text-[color:var(--aqt-fg-muted)]">
            {t("analytics.underrated.raiseNote")}
          </span>
        ) : null}
      </span>
    );
  }

  const confirmLabel = t("analytics.matchQuality.confirm");
  const dismissLabel = t("analytics.matchQuality.dismiss");
  return (
    <span className="inline-flex items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={answer.isPending}
        aria-pressed={verdict === "confirmed"}
        aria-label={confirmLabel}
        title={confirmLabel}
        onClick={() => answer.mutate("confirmed")}
      >
        <Check aria-hidden className={verdict === "confirmed" ? "text-[color:var(--aqt-up)]" : undefined} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={answer.isPending}
        aria-pressed={verdict === "dismissed"}
        aria-label={dismissLabel}
        title={dismissLabel}
        onClick={() => answer.mutate("dismissed")}
      >
        <X aria-hidden className={verdict === "dismissed" ? "text-[color:var(--aqt-rose)]" : undefined} />
      </Button>
    </span>
  );
}
