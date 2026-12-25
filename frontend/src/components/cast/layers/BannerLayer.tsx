import { useMemo, type CSSProperties } from "react";

import type { CastPlate } from "@/hooks/cast/useCastBanner";
import { inkOn, resolveCastColor } from "@/lib/cast/palette";
import type { CastBannerLayer } from "@/types/cast.types";

import { ALIGN, FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { move, SLIDE_IN, SLIDE_OUT, useChange } from "./motion";
import { Picture } from "./Picture";
import { textStyle, useCastRender } from "./render-context";

/** Where the plate waits, against its own size: behind the edge of the layer it stands at. */
const OFFSTAGE = { left: "-100%, 0", center: "0, 100%", right: "100%, 0" } as const;
/** The line under the title, against the title; under one that had to shrink it keeps more of its size. */
const DETAIL = 0.62;
const DETAIL_MOST = 0.8;
const TITLE_LINE = 1.15;
const DETAIL_LINE = 1.3;

/** The plate over a scene, while there is one. */
export function BannerLayer({ layer }: Readonly<{ layer: CastBannerLayer }>) {
  const { plate } = useCastRender();
  const { was, moving, end } = useChange(plate, plate?.id ?? null);
  const leaving = moving ? was : null;
  if (!plate && !leaving) return null;
  return (
    <LayerFrame layer={layer}>
      {leaving ? (
        <Plate
          key={leaving.id}
          layer={layer}
          plate={leaving}
          animation={move(SLIDE_OUT, 300)}
          // Under a new plate it is over when that one has arrived.
          onEnd={plate ? undefined : end}
        />
      ) : null}
      {plate ? (
        <Plate
          key={plate.id}
          layer={layer}
          plate={plate}
          animation={moving ? move(SLIDE_IN, 420) : undefined}
          onEnd={end}
        />
      ) : null}
    </LayerFrame>
  );
}

function Plate({
  layer,
  plate,
  animation,
  onEnd
}: Readonly<{ layer: CastBannerLayer; plate: CastPlate; animation?: string; onEnd?: () => void }>) {
  const { data, palette } = useCastRender();
  const side =
    plate.teamId === null
      ? undefined
      : (["a", "b"] as const).find((candidate) => data?.match?.teams[candidate].teamId === plate.teamId);
  const shades = palette[side ?? "event"];
  const fill = layer.fill === null ? shades.main : resolveCastColor(layer.fill, palette);
  const style = useMemo(() => {
    const own = textStyle(layer.style, palette);
    return layer.fill === null ? { ...own, color: inkOn(fill, fill) } : own;
  }, [layer, palette, fill]);
  const { align } = layer.style;
  const cut = layer.style.fit === "cut";
  const size = Math.min(
    layer.style.size,
    (layer.h * 0.9) / (TITLE_LINE + (plate.detail ? DETAIL * DETAIL_LINE : 0))
  );
  const line: CSSProperties = {
    display: "block",
    lineHeight: TITLE_LINE,
    ...(cut ? { overflow: "hidden", textOverflow: "ellipsis" } : null)
  };
  return (
    <div
      style={{ position: "absolute", inset: 0, display: "flex", justifyContent: ALIGN[align], overflow: "hidden" }}
    >
      <div
        data-part="plate"
        style={
          {
            display: "flex",
            maxWidth: "100%",
            height: "100%",
            overflow: "hidden",
            background: fill,
            borderRadius: layer.box.radius || undefined,
            animation,
            "--cast-side": OFFSTAGE[align]
          } as CSSProperties
        }
        // The portrait's own fade ends inside of it.
        onAnimationEnd={(event) => event.target === event.currentTarget && onEnd?.()}
      >
        {plate.heroUrl ? (
          <div style={{ position: "relative", flexShrink: 0, width: layer.h, background: shades.plate }}>
            <Picture src={plate.heroUrl} position="50% 18%" />
          </div>
        ) : null}
        <div style={{ minWidth: 0, boxSizing: "border-box", padding: `0 ${layer.h * 0.21}px` }}>
          <FitText
            text={
              <>
                <span style={line}>{plate.title}</span>
                {plate.detail ? (
                  <span
                    style={{
                      ...line,
                      fontSize: `min(${DETAIL_MOST}em, ${size * DETAIL}px)`,
                      lineHeight: DETAIL_LINE,
                      fontWeight: Math.min(layer.style.weight, 600),
                      letterSpacing: "normal"
                    }}
                  >
                    {plate.detail}
                  </span>
                ) : null}
              </>
            }
            size={size}
            style={style}
            align={align}
            cut={cut}
          />
        </div>
      </div>
    </div>
  );
}
