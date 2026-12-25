import { useTranslations } from "next-intl";

import { inkOn, resolveCastColor } from "@/lib/cast/palette";
import type { CastMvpLayer } from "@/types/cast.types";

import { FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { Picture } from "./Picture";
import { textStyle, useCastRender } from "./render-context";

/** The box this layer was drawn for; everything in it scales with the box. */
const DESIGN = { width: 780, height: 420 };
const PADDING = 32;

/** The best player of the last map. */
export function MvpLayer({ layer }: Readonly<{ layer: CastMvpLayer }>) {
  const t = useTranslations("cast.render.result");
  const { data, palette } = useCastRender();
  const result = data?.result;
  // After the final the scene is about the champion, not about one map.
  if (!result?.mvp || result.kind === "champion") return null;
  const { name, side, heroUrl, lines } = result.mvp;

  const k = Math.min(layer.w / DESIGN.width, layer.h / DESIGN.height);
  const fill = layer.fill === null ? palette[side].main : resolveCastColor(layer.fill, palette);
  const base = textStyle({ ...layer.style, align: "left" }, palette);
  const strong = layer.fill === null ? { ...base, color: inkOn(fill, palette[side].plate) } : base;
  const small = { ...strong, fontWeight: 700, letterSpacing: "normal", fontVariantNumeric: "tabular-nums" };
  const portrait = heroUrl ? Math.min(layer.h, (layer.w * DESIGN.height) / DESIGN.width) : 0;
  const line = (top: number, height: number) =>
    ({
      position: "absolute",
      left: portrait + PADDING * k,
      right: PADDING * k,
      top: (layer.h - DESIGN.height * k) / 2 + top * k,
      height: height * k
    }) as const;
  const size = layer.style.size * k;

  return (
    <LayerFrame layer={layer}>
      <div style={{ position: "absolute", inset: 0, background: fill }} />
      {heroUrl ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: portrait,
            height: layer.h,
            overflow: "hidden",
            background: palette[side].plate
          }}
        >
          <Picture src={heroUrl} position="50% 15%" />
        </div>
      ) : null}
      <div style={line(30, 44)}>
        <FitText text={t("mvp")} size={size * 0.44} style={small} />
      </div>
      <div style={line(72, 90)}>
        <FitText text={name} size={size} style={strong} floor={0.4} />
      </div>
      {lines.map((text, index) => (
        <div key={text} style={line(196 + index * 56, 56)}>
          <FitText text={text} size={size * 0.46} style={small} />
        </div>
      ))}
    </LayerFrame>
  );
}
