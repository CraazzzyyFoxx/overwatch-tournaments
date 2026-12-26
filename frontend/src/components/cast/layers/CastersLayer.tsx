import type { CSSProperties } from "react";

import { resolveCastColor } from "@/lib/cast/palette";
import type { CastCaster, CastCastersLayer } from "@/types/cast.types";

import { FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { Picture } from "./Picture";
import { LEAN, leanPath, textStyle, useCastRender } from "./render-context";

/** The narrowest and the widest a frame gets for its height: four casters stand close, one does not fill the scene. */
const ASPECT = { frames: [0.95, 1.5], print: [0.72, 1.25], slants: [1, 1.62] } as const;
/** An avatar is a small picture: it stands in the frame at this share of its height instead of being blown up. */
const AVATAR = 0.5;
const NAME_FLOOR = 0.5;

/** Who casts, a frame for each. A camera put over a frame in OBS covers the avatar in it. */
export function CastersLayer({ layer }: Readonly<{ layer: CastCastersLayer }>) {
  const { data, palette } = useCastRender();
  const casters = data?.casters ?? [];
  if (casters.length === 0) return null;
  const count = casters.length;
  // Slanted frames reach into each other by the slant itself.
  const lean = layer.look === "slants" ? LEAN : 0;
  const [narrow, wide] = ASPECT[layer.look];
  const free = layer.w - layer.gap * (count - 1);
  const aspect = Math.min(wide, Math.max(narrow, (free / layer.h + lean * (count - 1)) / count));
  const h = Math.min(layer.h, free / (aspect * count - lean * (count - 1)));
  const w = h * aspect;
  const step = w - h * lean + layer.gap;
  const left = (layer.w - (step * (count - 1) + w)) / 2;
  const name = textStyle(layer.style, palette);
  return (
    <LayerFrame layer={layer}>
      {casters.map((caster, index) => (
        <div
          key={`${index}-${caster.name}`}
          data-part="caster"
          // Slanted frames stand on the floor that mirrors them.
          style={{ position: "absolute", left: left + index * step, top: (layer.h - h) / (lean ? 1 : 2), width: w, height: h }}
        >
          <Frame layer={layer} caster={caster} w={w} h={h} name={name} />
        </div>
      ))}
    </LayerFrame>
  );
}

function Frame({
  layer,
  caster,
  w,
  h,
  name
}: Readonly<{ layer: CastCastersLayer; caster: CastCaster; w: number; h: number; name: CSSProperties }>) {
  const { palette } = useCastRender();
  const { event } = palette;
  // The label of a print is a part of it: a smaller print has a smaller one.
  const size = layer.style.size * (layer.look === "print" ? h / layer.h : 1);
  const row = layer.row ? resolveCastColor(layer.row, palette) : undefined;
  const text = (
    <FitText text={caster.name} size={size} style={name} align={layer.style.align} floor={NAME_FLOOR} />
  );

  if (layer.look === "print") {
    return (
      <>
        <div style={{ position: "absolute", inset: 0, overflow: "hidden", background: "#ffffff" }}>
          <Avatar caster={caster} size={h} style={{ ...name, color: "#0d0d10" }} print />
        </div>
        {/* Stuck on like a label, over the corner of the print. */}
        <div
          style={{
            position: "absolute",
            left: -size * 0.3,
            bottom: -size * 0.36,
            maxWidth: w + size * 0.3,
            height: size * 1.06,
            padding: `0 ${size * 0.2}px`,
            background: row
          }}
        >
          {text}
        </div>
      </>
    );
  }

  const slanted = layer.look === "slants";
  const strip = slanted ? 0 : size * 2.1;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        boxSizing: "border-box",
        borderRadius: slanted ? undefined : layer.box.radius,
        border: slanted ? undefined : `4px solid ${event.main}`,
        clipPath: leanPath(w, h, slanted ? "both" : "none"),
        background: slanted
          ? `linear-gradient(170deg, ${event.fill}, ${event.dark} 62%, ${event.plate})`
          : `radial-gradient(circle at 50% 35%, ${event.fill}, ${event.dark} 62%, ${event.plate})`
      }}
    >
      <div style={{ position: "absolute", inset: `0 0 ${strip}px 0` }}>
        <Avatar caster={caster} size={(h - strip) * (slanted ? AVATAR : AVATAR * 1.16)} style={name} lift={slanted ? h * 0.06 : 0} />
      </div>
      <div
        style={{
          position: "absolute",
          inset: slanted ? `auto ${h * LEAN + 16}px ${h * 0.045}px ${h * LEAN * 0.6}px` : "auto 0 0 0",
          height: slanted ? size * 1.35 : strip,
          padding: slanted ? undefined : `0 ${size * 0.7}px`,
          boxSizing: "border-box",
          background: row
        }}
      >
        {text}
      </div>
    </div>
  );
}

/** The caster's picture in the middle of the frame, or the first letter of the name. */
function Avatar({
  caster,
  size,
  style,
  lift = 0,
  print = false
}: Readonly<{ caster: CastCaster; size: number; style: CSSProperties; lift?: number; print?: boolean }>) {
  const box: CSSProperties = {
    position: "absolute",
    left: "50%",
    top: "50%",
    width: size,
    height: size,
    transform: `translate(-50%, -50%) translateY(${-lift}px)`,
    borderRadius: print ? undefined : "50%",
    overflow: "hidden"
  };
  if (caster.avatar_url) {
    return (
      <div style={box}>
        <Picture src={caster.avatar_url} filter={print ? "grayscale(1) contrast(1.3)" : undefined} />
      </div>
    );
  }
  return (
    <div style={{ ...box, background: print ? undefined : "rgba(0, 0, 0, 0.28)" }}>
      <FitText
        text={caster.name.slice(0, 1).toUpperCase()}
        size={size * (print ? 0.8 : 0.5)}
        style={{ ...style, letterSpacing: "normal" }}
        align="center"
      />
    </div>
  );
}
