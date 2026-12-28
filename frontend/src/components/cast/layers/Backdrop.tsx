import { useEffect, useRef } from "react";

import { backdropSize, paintBackdrop } from "@/lib/cast/backdrop";
import type { CastBackdrop } from "@/types/cast.types";

import { useCastRender } from "./render-context";

/** Thirty pictures a second look as smooth as sixty here, and the game on the same card needs the rest. */
const FRAME_MS = 1000 / 30;
/** A still picture is always the same moment. */
const STILL_AT = 46;
/** A card that draws nothing now may be on its way back. */
const RETRY_MS = 5000;
/** The lower half of the split one, for as long as it is not drawn: the text on it is white. */
const SPLIT = "linear-gradient(166.7deg, transparent 43.7%, #0d0d10 0)";

/** A scene's background that moves. Nothing where it cannot be drawn: the scene's plain one is under it. */
export function Backdrop({ kind }: Readonly<{ kind: CastBackdrop }>) {
  const { palette, fades } = useCastRender();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    if (!fades) {
      paintBackdrop(context, kind, palette, STILL_AT);
      return;
    }
    let request = 0;
    let drawn = -Infinity;
    const tick = (now: number) => {
      // A display's frame comes a little early or late: half of one is the tolerance.
      if (now - drawn >= FRAME_MS - 8) drawn = paintBackdrop(context, kind, palette) ? now : now + RETRY_MS;
      request = requestAnimationFrame(tick);
    };
    tick(performance.now());
    return () => cancelAnimationFrame(request);
  }, [kind, palette, fades]);
  const { w, h } = backdropSize(kind);
  return (
    <canvas
      ref={canvas}
      width={w}
      height={h}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        background: kind === "dots-split" ? SPLIT : undefined
      }}
    />
  );
}
