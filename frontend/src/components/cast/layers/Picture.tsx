import { useEffect, useState, type CSSProperties } from "react";

import { FADE_IN } from "./motion";
import { useCastRender } from "./render-context";

const FADE_MS = 220;
const RETRY_MS = 10_000;

/**
 * A picture that fills its parent. A new source is decoded first and then fades
 * in over the old one, so a change never shows an empty frame; one that cannot
 * be loaded leaves nothing, and is tried again.
 */
export function Picture({
  src,
  fit = "cover",
  position = "50% 50%",
  flip = false,
  filter,
  tint
}: Readonly<{
  src: string | null;
  fit?: "cover" | "contain";
  position?: string;
  flip?: boolean;
  filter?: string;
  /** Repaints the picture in one colour, keeping its light and shade. */
  tint?: string;
}>) {
  const { fades } = useCastRender();
  /** Bottom to top: what is shown, and what is fading in over it. */
  const [shown, setShown] = useState<string[]>([]);
  if (!fades && shown.length > 1) setShown(shown.slice(-1));

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      if (!src) {
        setShown([]);
        return;
      }
      const fail = () => {
        if (!live) return;
        setShown([]);
        timer = setTimeout(load, RETRY_MS);
      };
      const image = new Image();
      image.onerror = fail;
      image.onload = () => {
        // The source of an inactive OBS scene draws no frames: a decode would never finish there, and the fade would
        // play when the scene comes on.
        if (document.hidden) {
          if (live) setShown([src]);
          return;
        }
        image.decode().then(() => {
          if (live) setShown((old) => (old.at(-1) === src ? old : [...old.slice(-1), src]));
        }, fail);
      };
      image.src = src;
    };
    load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [src]);

  const base: CSSProperties = {
    position: "absolute",
    inset: 0,
    backgroundSize: fit,
    backgroundPosition: position,
    backgroundRepeat: "no-repeat",
    backgroundColor: tint,
    backgroundBlendMode: tint ? "luminosity" : undefined,
    transform: flip ? "scaleX(-1)" : undefined,
    filter
  };
  return shown.map((url, index) => (
    <div
      key={url}
      style={{
        ...base,
        backgroundImage: `url(${JSON.stringify(url)})`,
        animation: index > 0 ? `${FADE_IN} ${FADE_MS}ms ease-out` : undefined
      }}
      onAnimationEnd={() => setShown((current) => current.slice(-1))}
    />
  ));
}
