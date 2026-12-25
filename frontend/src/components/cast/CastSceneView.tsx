"use client";

import { useEffect, useMemo, useState } from "react";

import type { CastPlate } from "@/hooks/cast/useCastBanner";
import type { CastData } from "@/hooks/cast/useCastData";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { castPalette, resolveCastColor } from "@/lib/cast/palette";
import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import type { CastAsset, CastLayer, CastScene, CastStyleDocument } from "@/types/cast.types";

import { BannerLayer } from "./layers/BannerLayer";
import { BansLayer } from "./layers/BansLayer";
import { BoardLayer } from "./layers/BoardLayer";
import { BracketLayer } from "./layers/BracketLayer";
import { LayerFrame } from "./layers/LayerFrame";
import { MediaLayer } from "./layers/MediaLayer";
import { MvpLayer } from "./layers/MvpLayer";
import { PicksLayer } from "./layers/PicksLayer";
import { PictureLayer } from "./layers/PictureLayer";
import { ResultLayer } from "./layers/ResultLayer";
import { RosterLayer } from "./layers/RosterLayer";
import { SeriesLayer } from "./layers/SeriesLayer";
import { SponsorsLayer } from "./layers/SponsorsLayer";
import { TextLayer } from "./layers/TextLayer";
import { CAST_KEYFRAMES, useSettled } from "./layers/motion";
import { castFontFamily, CastRenderContext } from "./layers/render-context";

const CANVAS = { w: CAST_WIDTH, h: CAST_HEIGHT };

/** How long the first picture waits for its fonts before it is shown in whatever there is. */
const FONT_WAIT_MS = 3000;

/** 0 until the fonts the scene uses are there, then one more for every font that arrives later. */
function useFontsVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    const bump = () => live && setVersion((current) => current + 1);
    void document.fonts.ready.then(bump);
    const timer = setTimeout(bump, FONT_WAIT_MS);
    document.fonts.addEventListener("loadingdone", bump);
    return () => {
      live = false;
      clearTimeout(timer);
      document.fonts.removeEventListener("loadingdone", bump);
    };
  }, []);
  return version;
}

/** Each kind draws its own `LayerFrame`, or nothing at all without data. */
function Layer({ layer }: Readonly<{ layer: CastLayer }>) {
  switch (layer.type) {
    case "text":
      return <TextLayer layer={layer} />;
    case "shape":
      return <LayerFrame layer={layer} />;
    case "media":
      return <MediaLayer layer={layer} />;
    case "picture":
      return <PictureLayer layer={layer} />;
    case "bans":
      return <BansLayer layer={layer} />;
    case "series":
      return <SeriesLayer layer={layer} />;
    case "roster":
      return <RosterLayer layer={layer} />;
    case "board":
      return <BoardLayer layer={layer} />;
    case "bracket":
      return <BracketLayer layer={layer} />;
    case "sponsors":
      return <SponsorsLayer layer={layer} />;
    case "banner":
      return <BannerLayer layer={layer} />;
    case "result":
      return <ResultLayer layer={layer} />;
    case "mvp":
      return <MvpLayer layer={layer} />;
    case "picks":
      return <PicksLayer layer={layer} />;
  }
}

/**
 * One scene of a style at 1920x1080, exactly as OBS shows it. The look comes
 * from the document alone, never from the site's theme; whoever needs it
 * smaller scales the whole of it.
 */
export function CastSceneView({
  scene,
  document: style,
  assets,
  data,
  plate = null,
  still = false,
  size = CANVAS
}: Readonly<{
  scene: CastScene;
  document: CastStyleDocument;
  /** The uploaded files the document names. */
  assets: readonly CastAsset[];
  data: CastData | null;
  /** The plate over the scene, while there is one. */
  plate?: CastPlate | null;
  /** A picture to look at, not a broadcast: nothing in it moves or fades. */
  still?: boolean;
  /** What is drawn and clipped to; the whole canvas unless one layer is shown by itself. */
  size?: { w: number; h: number };
}>) {
  const { colors } = style;
  const fontsVersion = useFontsVersion();
  const fades = !useMediaQuery("(prefers-reduced-motion: reduce)") && style.motion && !still;
  // The left team too: when the sides change places, every score and winner changes and none of it is news.
  const match = data?.match;
  const settled = useSettled(style, `${data?.tournament?.id}/${match?.encounterId}/${match?.teams.a.id}`);
  const motion = fades && settled && fontsVersion > 0;
  const hintA = data?.match?.teams.a.captainHeroColor ?? null;
  const hintB = data?.match?.teams.b.captainHeroColor ?? null;
  const hintEvent = data?.workspace.color ?? null;
  const focus = data?.result?.winner ?? data?.draft?.made.at(0)?.teamColor ?? null;
  const palette = useMemo(
    () => castPalette(colors, { a: hintA, b: hintB, event: hintEvent }, focus),
    [colors, hintA, hintB, hintEvent, focus]
  );
  const render = useMemo(
    () => ({
      data,
      palette,
      assets: new Map(assets.map((asset) => [asset.id, asset])),
      fontsVersion,
      plate,
      fades,
      motion
    }),
    [data, palette, assets, fontsVersion, plate, fades, motion]
  );
  const css = useMemo(
    () =>
      [
        CAST_KEYFRAMES,
        ...assets
          .filter((asset) => asset.kind === "font")
          // One file serves every weight: without the range the browser would smear it into a fake bold.
          .map(
            (asset) =>
              `@font-face{font-family:${castFontFamily(asset.id)};src:url(${JSON.stringify(asset.url)});font-weight:100 900;font-display:block}`
          )
      ].join("\n"),
    [assets]
  );

  return (
    <CastRenderContext value={render}>
      <style>{css}</style>
      <div
        style={{
          position: "relative",
          width: size.w,
          height: size.h,
          overflow: "hidden",
          background: scene.background ? resolveCastColor(scene.background, palette) : undefined,
          visibility: fontsVersion === 0 ? "hidden" : undefined
        }}
      >
        {scene.layers.map((layer) => (layer.hidden ? null : <Layer key={layer.id} layer={layer} />))}
      </div>
    </CastRenderContext>
  );
}
