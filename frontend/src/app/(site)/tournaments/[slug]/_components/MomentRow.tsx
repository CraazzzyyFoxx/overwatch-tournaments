"use client";

import { ExternalLink, Play } from "lucide-react";
import { useTranslations } from "next-intl";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import PlayerName from "@/components/PlayerName";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { formatVodClock, twitchVodUrl } from "@/lib/social/stream-platform";
import type { MomentRecording } from "@/lib/tournament/moments";
import { cn } from "@/lib/utils";
import type { TournamentMoment } from "@/types/tournament.types";

/** Portrait, text, action: the action goes under the text where the row's own column is narrow. */
const ROW =
  "grid min-h-16 grid-cols-[2rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 py-2.5 @lg:grid-cols-[2rem_minmax(0,1fr)_13rem]";

/**
 * One of the tournament's best moments: who, on whom, what and against whom, and where to see it. With a recording
 * the action opens Twitch at that second, or plays it on the page when `onPlay` is given (Twitch is then the icon
 * beside it); without one it leads to the round on the match's timeline.
 */
export function MomentRow({
  moment,
  recording,
  onPlay,
  isPlaying = false,
  className
}: Readonly<{
  moment: TournamentMoment;
  /** `undefined` while the recordings are still loading, `null` when none caught the moment. */
  recording: MomentRecording | null | undefined;
  onPlay?: (recording: MomentRecording) => void;
  isPlaying?: boolean;
  className?: string;
}>) {
  const t = useTranslations("stream");
  const feat = t("moments.feat", {
    kills: moment.kills,
    seconds: Math.max(1, Math.round(moment.duration_s))
  });
  const label = `${moment.player.display.name}, ${feat}`;

  return (
    <li className={cn(ROW, isPlaying && "bg-[color:var(--aqt-overlay-3)]", className)}>
      <CatalogEntityImage entity={moment.character} size={32} decorative />
      <div className="grid min-w-0 gap-x-6 gap-y-0.5 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @3xl:items-center">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <PlayerName display={moment.player.display} className="text-ui" />
          {moment.character ? (
            <span className="text-caption text-[color:var(--aqt-fg-muted)]">{moment.character.name}</span>
          ) : null}
        </div>
        <p className="m-0 text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere">
          <span className="aqt-tnum font-medium text-[color:var(--aqt-fg)]">{feat}</span>
          {` · ${moment.map.name} · ${t("moments.against", { team: moment.opponent.name })}`}
        </p>
      </div>
      <div className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 @lg:col-start-3 @lg:justify-end">
        {recording === undefined ? (
          <Skeleton className="h-8 w-36" />
        ) : recording === null ? (
          <Button asChild variant="ghost" size="sm">
            <HoverPrefetchLink
              href={`/matches/${moment.match_id}?tab=timeline&round=${moment.round}`}
              aria-label={t("moments.timelineOf", { moment: label })}
            >
              {t("moments.timeline")}
            </HoverPrefetchLink>
          </Button>
        ) : (
          <WatchAction recording={recording} label={label} onPlay={onPlay} isPlaying={isPlaying} />
        )}
      </div>
    </li>
  );
}

function WatchAction({
  recording,
  label,
  onPlay,
  isPlaying
}: Readonly<{
  recording: MomentRecording;
  label: string;
  onPlay?: (recording: MomentRecording) => void;
  isPlaying: boolean;
}>) {
  const t = useTranslations("stream");
  const { vod, start, view } = recording;
  const time = formatVodClock(start);
  const twitch = { href: twitchVodUrl(vod.vod_id, start), target: "_blank", rel: "noopener noreferrer" };
  const watch = <span className="aqt-tnum">{t("moments.watch", { time })}</span>;
  const watchLabel = t("moments.watchOf", { time, moment: label });

  return (
    <>
      {onPlay ? (
        <span className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={watchLabel}
            aria-current={isPlaying ? "true" : undefined}
            onClick={() => onPlay(recording)}
          >
            <Play aria-hidden />
            {watch}
          </Button>
          <Button asChild variant="ghost" size="icon-sm">
            <a
              {...twitch}
              aria-label={t("vods.open", { chapter: label, time })}
              title={t("vods.open", { chapter: label, time })}
            >
              <ExternalLink aria-hidden />
            </a>
          </Button>
        </span>
      ) : (
        <Button asChild variant="outline" size="sm">
          <a {...twitch} aria-label={watchLabel}>
            {watch}
            <ExternalLink aria-hidden />
          </a>
        </Button>
      )}
      {view === "own" ? null : (
        <span className="min-w-0 text-label text-[color:var(--aqt-fg-dim)] wrap-anywhere @lg:text-right">
          {t("moments.view", { view, name: vod.player.name })}
        </span>
      )}
    </>
  );
}

/** `rows` moments on their way, on the rows' own grid. */
export function MomentRowsSkeleton({ rows, className }: Readonly<{ rows: number; className?: string }>) {
  const t = useTranslations("common");
  return (
    <div role="status">
      <span className="sr-only">{t("loading")}</span>
      <div aria-hidden className="divide-y divide-[color:var(--aqt-overlay-border)]">
        {Array.from({ length: rows }, (_, row) => (
          <div key={row} className={cn(ROW, className)}>
            <Skeleton className="size-8 rounded-full" />
            <div className="grid gap-1.5">
              <Skeleton className={cn("h-4", row % 2 ? "w-28" : "w-36")} />
              <Skeleton className="h-3.5 w-3/4" />
            </div>
            <Skeleton className="col-start-2 h-8 w-36 @lg:col-start-3 @lg:justify-self-end" />
          </div>
        ))}
      </div>
    </div>
  );
}
