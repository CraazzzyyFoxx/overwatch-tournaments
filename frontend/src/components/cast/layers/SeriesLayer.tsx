import { useMemo } from "react";
import { useTranslations } from "next-intl";

import type { CastSeriesLayer } from "@/types/cast.types";

import { LiveText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { WinFill } from "./motion";
import { Picture } from "./Picture";
import { leanPath, textStyle, useCastRender } from "./render-context";
import { layoutStrip } from "./strip";

/** The series in one line: played maps in their winner's colour, the map in play by name. */
export function SeriesLayer({ layer }: Readonly<{ layer: CastSeriesLayer }>) {
  const t = useTranslations("cast.render");
  const { data, palette } = useCastRender();
  const style = useMemo(() => textStyle(layer.style, palette), [layer.style, palette]);
  if (!data?.match || data.match.games.length === 0) return null;
  return (
    <LayerFrame layer={layer}>
      {layoutStrip(data.match.games, layer, 2.02).map(({ game, x, w }) => {
        const current = game.state === "current";
        const planned = game.state === "planned";
        return (
          <div
            key={game.position}
            style={{
              position: "absolute",
              left: x,
              top: 0,
              width: w,
              height: layer.h,
              background: "rgba(255, 255, 255, 0.12)",
              clipPath: leanPath(w, layer.h, layer.lean ? "both" : "none")
            }}
          >
            <WinFill
              winner={game.winner}
              look={(winner) => (
                <div
                  style={{ position: "absolute", inset: 0, background: winner ? palette[winner].dark : undefined }}
                >
                  <Picture
                    src={game.mapUrl}
                    tint={winner ? palette[winner].fill : undefined}
                    filter={
                      winner
                        ? "brightness(0.92) saturate(1.1)"
                        : // A map that has just been won was the one in play.
                          current || game.winner
                          ? "brightness(0.72)"
                          : `grayscale(1) brightness(${planned ? 0.45 : 0.8})`
                    }
                  />
                </div>
              )}
            />
            {current ? (
              <div style={{ position: "absolute", inset: `0 ${layer.h * 0.25}px` }}>
                <LiveText
                  text={game.mapName ?? t("map", { number: game.position })}
                  size={layer.style.size}
                  style={style}
                  align="center"
                />
              </div>
            ) : null}
          </div>
        );
      })}
    </LayerFrame>
  );
}
