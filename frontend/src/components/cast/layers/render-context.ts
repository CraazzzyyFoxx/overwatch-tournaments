import { createContext, useContext, useEffect, useState, type CSSProperties } from "react";

import type { CastPlate } from "@/hooks/cast/useCastBanner";
import type { CastData } from "@/hooks/cast/useCastData";
import { resolveCastColor, type CastPalette } from "@/lib/cast/palette";
import type { CastAsset, CastBox, CastFont, CastTextStyle } from "@/types/cast.types";

/** What every layer of a scene draws with. */
export interface CastRender {
  data: CastData | null;
  palette: CastPalette;
  assets: ReadonlyMap<number, CastAsset>;
  /** Goes up whenever a font has arrived: texts measure themselves again. */
  fontsVersion: number;
  /** The plate over the scene; `null` most of the time. */
  plate: CastPlate | null;
  /** A picture to look at, not a broadcast: it stays as it is. */
  still: boolean;
  /** Pictures fade into each other. Off in a still picture, and where the style or this computer wants no motion. */
  fades: boolean;
  /** What changes now moves into place: `fades`, and the change is news (`useSettled`). */
  motion: boolean;
}

export const CastRenderContext = createContext<CastRender | null>(null);

export function useCastRender(): CastRender {
  const render = useContext(CastRenderContext);
  if (!render) throw new Error("A broadcast layer is drawn outside CastSceneView");
  return render;
}

/** One across for every five down: the diagonal of the brand. */
export const LEAN = 0.2;
export const LEAN_DEGREES = (Math.atan(LEAN) * 180) / Math.PI;

/** The outline of a box whose left and/or right side follows the diagonal. */
export function leanPath(width: number, height: number, lean: CastBox["lean"]): string | undefined {
  if (lean === "none") return undefined;
  const shift = height * LEAN;
  const left = lean === "right" ? 0 : shift;
  const right = lean === "left" ? 0 : shift;
  return `polygon(${left}px 0, ${width}px 0, ${width - right}px ${height}px, 0 ${height}px)`;
}

export function boxStyle(box: CastBox, width: number, height: number, palette: CastPalette): CSSProperties {
  const fill = box.fill && resolveCastColor(box.fill, palette);
  const to = box.fill_to && resolveCastColor(box.fill_to, palette);
  const mask =
    box.fade === "none" ? undefined : `linear-gradient(to ${box.fade}, #000 ${100 - box.fade_size}%, transparent)`;
  return {
    // Not a standard, but OBS and every browser except Firefox draw it.
    WebkitBoxReflect: box.mirror ? "below 4px linear-gradient(transparent 58%, rgba(0, 0, 0, 0.42))" : undefined,
    background: to ? `linear-gradient(${box.angle}deg, ${fill ?? "transparent"}, ${to})` : (fill ?? undefined),
    borderRadius: box.radius || undefined,
    clipPath: leanPath(width, height, box.lean),
    maskImage: mask,
    WebkitMaskImage: mask
  };
}

export const castFontFamily = (assetId: number | string) => `cast-font-${assetId}`;

/** Onest stands behind every font: it draws the letters another one lacks. */
export function fontFamily(font: CastFont): string {
  const onest = "var(--font-onest), sans-serif";
  if (font === "onest") return onest;
  return `${font === "inter" ? "var(--font-inter)" : castFontFamily(font.replace("asset:", ""))}, ${onest}`;
}

/** The look of a text except its size, which `FitText` sets; lengths are in em so they shrink with it. */
export function textStyle(style: CastTextStyle, palette: CastPalette): CSSProperties {
  return {
    fontFamily: fontFamily(style.font),
    fontWeight: style.weight,
    color: resolveCastColor(style.color, palette),
    textAlign: style.align,
    textTransform: style.uppercase ? "uppercase" : undefined,
    letterSpacing: `${style.spacing / style.size}em`,
    transform: style.lean ? `skewX(-${LEAN_DEGREES}deg)` : undefined,
    textShadow:
      [style.glow && `0 0 0.42em ${palette.event.fill}b0`, style.shadow && "0 0.04em 0.12em rgba(0, 0, 0, 0.65)"]
        .filter(Boolean)
        .join(", ") || undefined
  };
}

/**
 * The wall clock, four times a second while something counts down, still
 * otherwise. A hidden page gets a tick a minute at best, so the moment it is
 * shown is a tick too: a scene never comes on with the time it was hidden at.
 */
export function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 250);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [ticking]);
  return now;
}
