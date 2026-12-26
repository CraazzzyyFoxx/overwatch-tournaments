"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { tournamentMomentsQueryOptions } from "@/lib/tournament/insights-query";
import { findMomentRecording, momentKey, type MomentRecording } from "@/lib/tournament/moments";
import type { StreamVod } from "@/types/stream.types";
import type { Tournament, TournamentMoment } from "@/types/tournament.types";

import { MomentRow, MomentRowsSkeleton } from "../../_components/MomentRow";

const SHOWN = 8;

/** The tournament's best moments over the past broadcasts; a recorded one plays in the page's one player. */
export function StreamMoments({
  tournament,
  vods,
  playing,
  onPlay
}: Readonly<{
  tournament: Pick<Tournament, "id" | "status">;
  vods: readonly StreamVod[];
  /** The moment in the player, if one is playing. */
  playing: TournamentMoment | undefined;
  onPlay: (moment: TournamentMoment, recording: MomentRecording) => void;
}>) {
  const t = useTranslations("stream.moments");
  const [expanded, setExpanded] = useState(false);
  const { data, isPending, isError, error, refetch } = useQuery(tournamentMomentsQueryOptions(tournament));
  const moments = data?.moments ?? [];

  if (moments.length === 0 && !isPending && !isError) return null;

  return (
    <section aria-labelledby="moments-heading">
      <h2 id="moments-heading" className="m-0 text-ui font-semibold text-[color:var(--aqt-fg)]">
        {t("title")}
      </h2>
      <p className="m-0 mt-0.5 text-caption text-[color:var(--aqt-fg-muted)]">{t("lede")}</p>
      <Card className="@container mt-3 overflow-hidden">
        {isPending ? (
          <MomentRowsSkeleton rows={SHOWN} className="px-3.5" />
        ) : moments.length === 0 ? (
          <div className="p-3.5">
            <LoadErrorNote title={t("error")} error={error} onRetry={() => void refetch()} />
          </div>
        ) : (
          <>
            <ol
              id="moments-list"
              className="m-0 list-none divide-y divide-[color:var(--aqt-overlay-border)] p-0"
            >
              {(expanded ? moments : moments.slice(0, SHOWN)).map((moment) => (
                <MomentRow
                  key={momentKey(moment)}
                  moment={moment}
                  recording={findMomentRecording(moment, vods)}
                  onPlay={(recording) => onPlay(moment, recording)}
                  isPlaying={playing !== undefined && momentKey(playing) === momentKey(moment)}
                  className="px-3.5"
                />
              ))}
            </ol>
            {moments.length > SHOWN ? (
              <div className="border-t border-[color:var(--aqt-overlay-border)] p-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  aria-expanded={expanded}
                  aria-controls="moments-list"
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
                  {expanded ? t("showLess") : t("showAll", { count: moments.length })}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </section>
  );
}
