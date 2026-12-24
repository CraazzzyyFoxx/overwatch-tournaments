"use client";

import { useEffect, useMemo, useState } from "react";

import type { CastData } from "@/hooks/cast/useCastData";
import { castPalette, resolveCastColor } from "@/lib/cast/palette";
import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import type { CastAsset, CastLayer, CastScene, CastStyleDocument } from "@/types/cast.types";

import { BansLayer } from "./layers/BansLayer";
import { BoardLayer } from "./layers/BoardLayer";
import { BracketLayer } from "./layers/BracketLayer";
import { LayerFrame } from "./layers/LayerFrame";
import { MediaLayer } from "./layers/MediaLayer";
import { FADE_IN } from "./layers/Picture";
import { PictureLayer } from "./layers/PictureLayer";
import { RosterLayer } from "./layers/RosterLayer";
import { SeriesLayer } from "./layers/SeriesLayer";
import { SponsorsLayer } from "./layers/SponsorsLayer";
import { TextLayer } from "./layers/TextLayer";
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
  }
}

/**
 * One scene of a style at 1920x1080, exactly as OBS shows it. The look comes
 * from the document alone, never from the site's theme; whoever needs it
 * smaller scales the whole of it.
 */
export function CastSceneView({
  scene,
  document: { colors },
  assets,
  data,
  size = CANVAS
}: Readonly<{
  scene: CastScene;
  document: CastStyleDocument;
  /** The uploaded files the document names. */
  assets: readonly CastAsset[];
  data: CastData | null;
  /** What is drawn and clipped to; the whole canvas unless one layer is shown by itself. */
  size?: { w: number; h: number };
}>) {
  const fontsVersion = useFontsVersion();
  const hintA = data?.match?.teams.a.captainHeroColor ?? null;
  const hintB = data?.match?.teams.b.captainHeroColor ?? null;
  const hintEvent = data?.workspace.color ?? null;
  const palette = useMemo(
    () => castPalette(colors, { a: hintA, b: hintB, event: hintEvent }),
    [colors, hintA, hintB, hintEvent]
  );
  const render = useMemo(
    () => ({ data, palette, assets: new Map(assets.map((asset) => [asset.id, asset])), fontsVersion }),
    [data, palette, assets, fontsVersion]
  );
  const css = useMemo(
    () =>
      [
        `@keyframes ${FADE_IN}{from{opacity:0}}`,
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
