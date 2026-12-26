import { useMemo } from "react";
import { useTranslations } from "next-intl";

import { listedPicks } from "@/lib/cast/draft";
import { resolveCastColor } from "@/lib/cast/palette";
import type { CastPicksLayer } from "@/types/cast.types";

import { FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { textStyle, useCastRender } from "./render-context";

/** The row this layer was drawn for; everything in a row scales with the size of the names. */
const DESIGN_ROW = 96;
const DESIGN_SIZE = 34;

/** The latest picks of the draft. */
export function PicksLayer({ layer }: Readonly<{ layer: CastPicksLayer }>) {
  const t = useTranslations("cast.render.draft");
  const { data, palette } = useCastRender();
  const name = useMemo(() => textStyle({ ...layer.style, align: "left" }, palette), [layer.style, palette]);
  const number = useMemo(
    () => ({ ...name, opacity: 0.55, letterSpacing: "normal", fontVariantNumeric: "tabular-nums" }),
    [name]
  );
  const team = useMemo(() => ({ ...name, fontWeight: 600, opacity: 0.65 }), [name]);
  const picks = data?.draft ? listedPicks(data.draft, layer.rows) : [];
  if (picks.length === 0) return null;

  const row = Math.max(
    1,
    Math.min((DESIGN_ROW * layer.style.size) / DESIGN_SIZE, (layer.h - layer.gap * (layer.rows - 1)) / layer.rows)
  );
  const k = row / DESIGN_ROW;
  const cut = layer.style.fit === "cut";

  return (
    <LayerFrame layer={layer}>
      {picks.map((pick, index) => (
        <div
          key={pick.number}
          data-part="row"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: index * (row + layer.gap),
            height: row,
            display: "flex",
            alignItems: "center",
            boxSizing: "border-box",
            padding: `0 ${24 * k}px 0 ${22 * k}px`,
            background: resolveCastColor(layer.row, palette)
          }}
        >
          <div style={{ flexShrink: 0, width: 66 * k, height: "100%", marginRight: 10 * k }}>
            <FitText text={String(pick.number)} size={DESIGN_SIZE * k} style={number} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ height: 44 * k }}>
              <FitText text={pick.player} size={DESIGN_SIZE * k} style={name} cut={cut} floor={0.6} />
            </div>
            <div style={{ height: 30 * k }}>
              <FitText text={t("to", { team: pick.team })} size={24 * k} style={team} cut={cut} floor={0.6} />
            </div>
          </div>
          {pick.roleIconUrl ? (
            <div
              style={{
                flexShrink: 0,
                width: 44 * k,
                height: 44 * k,
                marginLeft: 16 * k,
                opacity: 0.65,
                background: name.color,
                WebkitMask: `url(${JSON.stringify(pick.roleIconUrl)}) center / contain no-repeat`
              }}
            />
          ) : null}
        </div>
      ))}
    </LayerFrame>
  );
}
