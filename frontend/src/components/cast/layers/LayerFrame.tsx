import type { ReactNode } from "react";

import type { CastLayer } from "@/types/cast.types";

import { boxStyle, useCastRender } from "./render-context";

const SIDE_COLOR = /^[ab](-|$)/;

/** The colours a layer is made of, when it is nothing but a colour. */
function ownColors(layer: CastLayer) {
  if (layer.type === "shape") return [layer.box.fill, layer.box.fill_to];
  return layer.type === "text" ? [layer.style.color] : [];
}

/**
 * A layer's place on the canvas and its box. Drawn by the layer itself, around
 * its content: a layer with nothing to say leaves no empty plate behind. Nor
 * does a shape or a text in a team's colour while there is no match, and so no team.
 */
export function LayerFrame({ layer, children }: Readonly<{ layer: CastLayer; children?: ReactNode }>) {
  const { data, palette } = useCastRender();
  if (!data?.match && ownColors(layer).some((color) => color && SIDE_COLOR.test(color))) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: layer.x,
        top: layer.y,
        width: layer.w,
        height: layer.h,
        opacity: layer.opacity,
        overflow: layer.type === "picture" || layer.type === "media" ? "hidden" : undefined,
        ...boxStyle(layer.box, layer.w, layer.h, palette)
      }}
    >
      {children}
    </div>
  );
}
