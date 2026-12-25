"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { MatchReportForm, matchReportDraftKey } from "@/components/tournaments/MatchReportForm";
import { SIDE_TEXT } from "@/components/match/EncounterAtoms";
import { MapArt } from "@/components/match/MapArt";
import type { PregameCharacterRound } from "@/disciplines/types";
import type { Encounter } from "@/types/encounter.types";

import { PregameCharacterBans } from "./PregameCharacterBans";
import type { PregameSeriesMap } from "@/components/pick-ban/pregameRoom.model";
import type { RoomMetadata } from "./usePregameRoomData";

interface PregameFinalReportProps {
  encounter: Encounter;
  /** The participation the viewer captains; null for anyone who captains none: the report is per-team. */
  viewerTeamId: number | null;
  /**
   * Whether a series report exists to be filed at all. False for a scrim room:
   * it publishes no result, and the form is built from a per-tournament config
   * the scrims container does not have — so the closing screen carries nothing
   * but the series' own ban record.
   */
  reportable?: boolean;
  /** The maps of the series, in play order, with their accepted scores. */
  series: PregameSeriesMap[];
  /** What each map was played without; one round-less set when the bans covered the whole series. */
  heroRounds: PregameCharacterRound[];
  /** The only heroes a map was played with; null when every one was. */
  playableOf: (round: number) => ReactNode;
  /**
   * The room's game's metadata, as the bans' module slot needs it: loading, failed (with a retry) or ready.
   */
  metadata: RoomMetadata;
  /** Where the room hands the viewer back — the page they opened it from. */
  returnTo: string;
}

/**
 * The loop's last step: nothing is left to pick or ban — with a map veto that
 * means every map has been played and reconciled — so what remains is the
 * SERIES report. That is the one carrying the match codes, the closeness rating
 * and whatever custom fields the organizer configured.
 *
 * Anyone with nothing to file — a spectator, an admin who captains neither
 * team, or a scrim captain — gets only the series' ban record.
 *
 * Filing it returns the viewer to `returnTo` rather than the encounter page —
 * mid-tournament the room is opened from the bracket, and that is where the
 * next match is picked.
 */
export function PregameFinalReport({
  encounter,
  viewerTeamId,
  reportable = true,
  series,
  heroRounds,
  playableOf,
  metadata,
  returnTo
}: Readonly<PregameFinalReportProps>) {
  const t = useTranslations("pickBan.room");
  const router = useRouter();

  const maps = [
    ...series.map((map) => ({
      ...map,
      playable: playableOf(map.round),
      board: heroRounds.find((block) => block.round === map.round) ?? null
    })),
    ...heroRounds
      .filter((block) => !series.some((map) => map.round === block.round))
      .map((block) => ({
        round: null,
        name: null,
        item: undefined,
        score: null,
        playable: null,
        board: block
      }))
  ];

  // Captains may still file reports after the official result is confirmed.
  const settled = viewerTeamId == null || !reportable;

  const back = (
    <Button variant="outline" size="lg" asChild>
      <Link href={returnTo}>
        <ArrowLeft aria-hidden />
        {t("back")}
      </Link>
    </Button>
  );

  return (
    <>
      {settled ? null : (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle asChild className="font-display text-title font-bold">
              <h2>{t("finalReport.title")}</h2>
            </CardTitle>
            <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("finalReport.hint")}</p>
          </CardHeader>
          <CardContent>
            <MatchReportForm
              key={matchReportDraftKey(encounter)}
              encounter={encounter}
              onSubmitted={() => router.push(returnTo)}
              cancelAction={back}
            />
          </CardContent>
        </Card>
      )}

      {/* Below the report, not above it: the report is what the captain came to file. */}
      <ol aria-label={t("series.label")} data-hero-record className="flex flex-wrap gap-4">
        {maps.map(({ round, name, item, score, playable, board }) => (
          <li
            key={round ?? "series"}
            className="min-w-0 max-w-3xl flex-[1_1_min(100%,24rem)] overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]"
          >
            {round == null ? (
              <p className="px-5 pt-5 font-display text-title font-bold">
                {t("heroBans.seriesTitle")}
              </p>
            ) : (
              <div className="relative isolate flex h-36 items-end justify-between gap-4 overflow-hidden px-5 pb-4">
                {item?.image_path ? (
                  <MapArt src={item.image_path} sizes="(max-width: 768px) 100vw, 50vw" />
                ) : null}
                <div className="min-w-0">
                  <p className="text-body text-[color:var(--aqt-fg-muted)]">
                    {t("stage.map", { n: round })}
                  </p>
                  <p className="truncate font-display text-headline font-bold leading-tight">
                    {name}
                  </p>
                </div>
                {score != null ? (
                  <p className="shrink-0 font-display text-display font-extrabold leading-none tabular-nums">
                    <span className={SIDE_TEXT[1]}>{score.one}</span>
                    <span className="text-[color:var(--aqt-fg-faint)]">:</span>
                    <span className={SIDE_TEXT[2]}>{score.two}</span>
                  </p>
                ) : null}
              </div>
            )}
            {board != null || playable != null ? (
              <div className="flex flex-col gap-5 p-5">
                {playable}
                {board != null ? (
                  <PregameCharacterBans
                    encounterId={encounter.id}
                    metadata={metadata}
                    board={board}
                    teams={encounter.teams}
                    record
                  />
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </>
  );
}
