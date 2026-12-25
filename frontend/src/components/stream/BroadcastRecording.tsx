"use client";

import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";

import { SectionHead } from "@/components/match/EncounterAtoms";
import { SocialIcon } from "@/components/social/SocialIcon";
import { useChapterPlace } from "@/components/stream/PastBroadcasts";
import { TournamentTeamCardFrame } from "@/components/TournamentTeamCard";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { useFormatter } from "@/lib/datetime/client";
import {
  detectStreamPlatform,
  formatVodClock,
  streamPlatformLabel,
  twitchVodUrl
} from "@/lib/social/stream-platform";
import type { OfficialVod } from "@/types/stream.types";

const STARTED_AT = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } as const;
const ROW = "flex min-w-0 items-baseline gap-3 px-3.5 py-2.5";

/**
 * The tournament's own broadcast of one match, cut into what the viewer saw.
 * On Twitch every line opens the recording at that second. Elsewhere the
 * recording has no address we know, so the times are only told and the one link
 * goes to the channel.
 */
export function BroadcastRecording({ vods }: Readonly<{ vods: OfficialVod[] }>) {
  const t = useTranslations();
  const format = useFormatter();
  const place = useChapterPlace(", ");

  return (
    <section aria-labelledby="broadcast-recording-heading">
      <SectionHead titleId="broadcast-recording-heading" title={t("stream.recording.heading")} />
      <div className="grid gap-3">
        {vods.map((vod) => {
          const { vod_id: vodId } = vod;
          const platform = detectStreamPlatform(vod.url);
          return (
            <TournamentTeamCardFrame
              key={vodId ?? vod.started_at}
              name={<span className="truncate">{vod.channel}</span>}
              metricValue={
                <span className="text-caption font-normal text-[color:var(--aqt-fg-muted)]">
                  {format.dateTime(new Date(vod.started_at), STARTED_AT)}
                </span>
              }
            >
              <ol className="m-0 list-none divide-y divide-[color:var(--aqt-overlay-border)] p-0">
                {vod.chapters.map((chapter, index) => {
                  const clock = formatVodClock(chapter.offset_s);
                  const label = place(chapter);
                  const line = (
                    <>
                      <span className="aqt-tnum min-w-14 shrink-0 text-caption font-semibold text-[color:var(--aqt-teal)]">
                        {clock}
                      </span>
                      <span className="min-w-0 truncate text-caption text-[color:var(--aqt-fg)]">{label}</span>
                    </>
                  );
                  return (
                    // Static between reads, and two chapters can share every field.
                    <li key={index}>
                      {vodId === null ? (
                        <div className={ROW}>{line}</div>
                      ) : (
                        <RowButton asChild className={`${ROW} pointer-coarse:min-h-11`}>
                          <a
                            href={twitchVodUrl(vodId, chapter.offset_s)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={t("stream.vods.open", { chapter: label, time: clock })}
                            title={label}
                          >
                            {line}
                          </a>
                        </RowButton>
                      )}
                    </li>
                  );
                })}
              </ol>
              <div className="border-t border-[color:var(--aqt-overlay-border)] px-3.5 py-2.5">
                <Button asChild variant="outline" size="sm" className="pointer-coarse:min-h-11">
                  <a
                    // The recording itself runs for hours: the button starts it at this match.
                    href={vodId === null ? vod.url : twitchVodUrl(vodId, vod.chapters[0].offset_s)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <SocialIcon provider={platform} size={14} decorative />
                    {t("stream.broadcast.watchOn", {
                      platform: streamPlatformLabel({ platform, url: vod.url, channel: vod.channel })
                    })}
                    <ExternalLink aria-hidden />
                  </a>
                </Button>
              </div>
            </TournamentTeamCardFrame>
          );
        })}
      </div>
    </section>
  );
}
