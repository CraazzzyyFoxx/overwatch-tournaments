import { useMemo } from "react";

import type { CastSponsorsLayer } from "@/types/cast.types";

import { FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { useCastRender } from "./render-context";

const ALIGN = { left: "flex-start", center: "center", right: "flex-end" } as const;

/** The tournament's sponsors in a row; one without a logo stands there by name. */
export function SponsorsLayer({ layer }: Readonly<{ layer: CastSponsorsLayer }>) {
  const { data, palette } = useCastRender();
  const color = palette.event.body;
  const name = useMemo(() => ({ fontFamily: "var(--font-onest), sans-serif", fontWeight: 700, color }), [color]);
  const sponsors = data?.tournament?.sponsors ?? [];
  if (sponsors.length === 0) return null;
  const share = (layer.w - (sponsors.length - 1) * layer.gap) / sponsors.length;
  return (
    <LayerFrame layer={layer}>
      <div style={{ display: "flex", height: "100%", gap: layer.gap, justifyContent: ALIGN[layer.align] }}>
        {sponsors.map((sponsor) =>
          sponsor.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- the logo's own width sets the row
            <img
              key={sponsor.id}
              src={sponsor.logoUrl}
              alt=""
              style={{ height: "100%", width: "auto", maxWidth: share, objectFit: "contain" }}
            />
          ) : (
            <div key={sponsor.id} style={{ width: share, height: "100%" }}>
              <FitText text={sponsor.name} size={layer.h * 0.4} style={name} align="center" />
            </div>
          )
        )}
      </div>
    </LayerFrame>
  );
}
