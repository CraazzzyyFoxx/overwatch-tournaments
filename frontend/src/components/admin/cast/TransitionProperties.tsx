"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Play } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import type { CastShades } from "@/lib/cast/palette";
import { CAST_WIDTH } from "@/lib/cast/scenes";
import {
  DOORS_END,
  drawTransition,
  loadDoorPicture,
  stingerAsset,
  stingerMoments,
  type DoorPicture
} from "@/lib/cast/stinger";
import type { CastAsset, CastStyleDocument, CastThemeKey, CastTransition } from "@/types/cast.types";
import { FieldGroup, NumberField } from "./fields";
import { FileRow } from "./FileRow";

/** `CastTransition.switch_ms` of the contract. */
const MAX_SWITCH_MS = 10_000;

/** What covers the change of scenes in OBS: the doors with a picture between them, or a video of the community's own. */
export function TransitionProperties({
  workspaceId,
  logoUrl,
  document,
  assets,
  shades,
  onChange,
  onUpload
}: Readonly<{
  workspaceId: number;
  /** The community's, which stands between the doors until there is a picture. */
  logoUrl: string | null;
  document: CastStyleDocument;
  assets: readonly CastAsset[];
  /** Of the event's colour. */
  shades: CastShades;
  onChange: (transition: Partial<CastTransition>) => void;
  /** Called as an upload starts, for what to do with the file once it is there. */
  onUpload: () => (file: CastAsset) => void;
}>) {
  const t = useTranslations("cast.editor.transition");
  const asset = stingerAsset({ document, assets });
  const video = asset?.kind === "video" ? asset : null;
  const picture = video ? null : asset;
  const still = stingerMoments({ document, assets }).change / 1000;
  const file = {
    workspaceId,
    assets,
    onChange: (asset_id: number | null) => onChange({ asset_id }),
    onUpload
  };
  return (
    <FieldGroup title={t("title")}>
      <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("hint")}</p>
      {video ? (
        <VideoPreview key={video.id} url={video.url} still={still} />
      ) : (
        <DoorsPreview theme={document.theme} picture={picture} logoUrl={logoUrl} shades={shades} still={still} />
      )}
      <FileRow label={t("picture")} kind="image" assetId={picture?.id ?? null} {...file} />
      <FileRow label={t("video")} kind="video" assetId={video?.id ?? null} {...file} />
      {video ? (
        <>
          <NumberField
            label={t("switch")}
            value={document.transition.switch_ms}
            min={0}
            max={MAX_SWITCH_MS}
            onChange={(switch_ms) => onChange({ switch_ms })}
          />
          <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("switchHint")}</p>
        </>
      ) : (
        <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("pictureHint")}</p>
      )}
    </FieldGroup>
  );
}

/** A picture of the moment OBS changes the scene, and the whole transition on a press. */
function Preview({ onPlay, children }: Readonly<{ onPlay: () => void; children: ReactNode }>) {
  const t = useTranslations("cast.editor.transition");
  return (
    <>
      <div className="aspect-video overflow-hidden rounded-sm bg-[color:var(--aqt-bg)]">{children}</div>
      <Button variant="outline" size="sm" className="self-start" onClick={onPlay}>
        <Play aria-hidden />
        {t("play")}
      </Button>
    </>
  );
}

function DoorsPreview({
  theme,
  picture: asset,
  logoUrl,
  shades,
  still
}: Readonly<{
  theme: CastThemeKey | null;
  picture: CastAsset | null;
  logoUrl: string | null;
  shades: CastShades;
  still: number;
}>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef(0);
  const [picture, setPicture] = useState<DoorPicture | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const show = (loaded: DoorPicture | null) => !abort.signal.aborted && setPicture(loaded);
    // Without it the doors are shown bare; the download is where it has to be there.
    loadDoorPicture(asset, logoUrl, abort.signal).then(show, () => show(null));
    return () => abort.abort();
  }, [asset, logoUrl]);

  const draw = useCallback(
    (t: number) => {
      const context = canvas.current?.getContext("2d");
      if (!context) return;
      const scale = context.canvas.width / CAST_WIDTH;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      drawTransition(context, t, { theme, shades, picture });
    },
    [theme, shades, picture]
  );
  useEffect(() => {
    draw(still);
    // Doors of another colour must not be drawn over by the ones still moving.
    return () => cancelAnimationFrame(frame.current);
  }, [draw, still]);

  const play = () => {
    cancelAnimationFrame(frame.current);
    const started = performance.now();
    const step = (now: number) => {
      const t = Math.max(0, now - started) / 1000;
      draw(t < DOORS_END ? t : still);
      if (t < DOORS_END) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };
  return (
    <Preview onPlay={play}>
      <canvas ref={canvas} width={640} height={360} aria-hidden className="size-full" />
    </Preview>
  );
}

function VideoPreview({ url, still }: Readonly<{ url: string; still: number }>) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    video.current!.currentTime = still;
  }, [still]);
  return (
    <Preview
      onPlay={() => {
        video.current!.currentTime = 0;
        void video.current!.play();
      }}
    >
      <video
        ref={video}
        src={url}
        muted
        playsInline
        preload="auto"
        aria-hidden
        tabIndex={-1}
        className="size-full object-contain"
        onEnded={() => (video.current!.currentTime = still)}
      />
    </Preview>
  );
}
