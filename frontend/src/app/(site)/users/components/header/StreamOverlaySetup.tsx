"use client";

import { useTranslations } from "next-intl";

import { CopyRow } from "@/components/cast/panel/CopyRow";
import { PlayerStrip, StripView } from "@/components/cast/PlayerStrip";
import { MoreLink } from "@/components/site/open-layout";
import { STRIP_SIZE } from "@/lib/cast/player-strip";
import { playerStripPath } from "@/lib/cast/scenes";

/** Rendered after a press, so `window` is there. */
export function StreamOverlaySetup({ playerId }: Readonly<{ playerId: number }>) {
  const t = useTranslations("cast.strip.setup");
  const tRender = useTranslations("cast.render");
  const sample = (
    <StripView
      picture={{
        own: t("own"),
        rival: t("rival"),
        label: null,
        value: "2 : 1",
        caption: [tRender("sample.tournament"), tRender("map", { number: 4 })].join(" · ")
      }}
    />
  );
  return (
    <div className="min-w-0 space-y-5">
      <div
        role="img"
        aria-label={t("preview")}
        className="flex h-44 flex-col justify-end rounded-lg bg-linear-to-br from-[color:var(--aqt-fg-faint)] via-[color:var(--aqt-border-3)] to-[color:var(--aqt-fg-dim)] p-4"
      >
        <PlayerStrip playerId={playerId} idle={sample} />
      </div>
      <ol className="list-decimal space-y-3 pl-5 text-body marker:font-semibold marker:text-[color:var(--aqt-fg-muted)]">
        <li>{t("source")}</li>
        <li className="space-y-2">
          <p>{t("address")}</p>
          <CopyRow value={`${window.location.origin}${playerStripPath(playerId)}`} what={t("what")} />
        </li>
        <li>{t("size", { width: STRIP_SIZE.w, height: STRIP_SIZE.h })}</li>
      </ol>
      <MoreLink href="/docs/players/stream-overlay">{t("help")}</MoreLink>
    </div>
  );
}
