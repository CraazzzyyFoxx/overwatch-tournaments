import { useMemo } from "react";
import { useTranslations } from "next-intl";

import type { CastGame } from "@/lib/cast/series";
import type { CastBoardLayer } from "@/types/cast.types";

import { BanTiles } from "./BanTiles";
import { FitText, LiveText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { WinFill } from "./motion";
import { Picture } from "./Picture";
import { LEAN, leanPath, textStyle, useCastRender } from "./render-context";
import { layoutStrip } from "./strip";

/** The strip this layer was drawn for; everything in a strip scales with its height. */
const DESIGN_HEIGHT = 640;

/** Every map of the series, tall: picture, score, name and what each side banned. */
export function BoardLayer({ layer }: Readonly<{ layer: CastBoardLayer }>) {
  const { data } = useCastRender();
  if (!data?.match || data.match.games.length === 0) return null;
  return (
    <LayerFrame layer={layer}>
      {layoutStrip(data.match.games, layer, 1.58).map(({ game, x, w }) => (
        <MapStrip key={game.position} layer={layer} game={game} x={x} w={w} />
      ))}
    </LayerFrame>
  );
}

function MapStrip({
  layer,
  game,
  x,
  w
}: Readonly<{ layer: CastBoardLayer; game: CastGame; x: number; w: number }>) {
  const t = useTranslations("cast.render");
  const { data, palette } = useCastRender();
  const k = layer.h / DESIGN_HEIGHT;
  const current = game.state === "current";
  const winner = game.winner && palette[game.winner];
  const style = useMemo(() => {
    const base = textStyle(layer.style, palette);
    return winner ? { ...base, color: winner.main } : base;
  }, [layer.style, palette, winner]);
  const small = useMemo(() => ({ ...style, fontWeight: 600, letterSpacing: "normal" }), [style]);
  const digits = useMemo(() => ({ ...style, fontVariantNumeric: "tabular-nums", letterSpacing: "-0.035em" }), [style]);

  /** A line of the strip: its left end follows the slope, `bottom` pixels above the strip's foot. */
  const line = (bottom: number, height: number) => {
    const slope = layer.lean ? (bottom + height / 2) * LEAN : 0;
    const left = 26 + slope;
    return {
      position: "absolute",
      left: left * k,
      bottom: bottom * k,
      height: height * k,
      width: w - (layer.lean ? layer.h * LEAN : 0) - 44 * k
    } as const;
  };
  const size = layer.style.size;
  const nameSize = current ? size * 1.88 : size;
  const banHeight = (current ? 88 : 80) * k;
  // Two equal shares, so one side's third ban does not push the other side out of the strip.
  const bansWidth = w - (layer.lean ? layer.h * LEAN : 0) - 40 * k;
  const choosing = (side: "a" | "b") =>
    current && data?.match?.turn?.kind === "hero" && data.match.turn.sides.includes(side);
  const banCount = Math.max(1, game.bans.a.length + Number(choosing("a")));
  const tile = (current ? 112 : 96) * k;
  const step = tile - (layer.lean ? banHeight * LEAN : 0) + (current ? 11 : 8) * k;
  const share = Math.min(bansWidth / 2, tile + (banCount - 1) * step);
  const bansTop = layer.h - 112 * k;
  const bansLeft = (layer.lean ? (112 * k - banHeight) * LEAN : 0) + 24 * k;

  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: 0,
        width: w,
        height: layer.h,
        overflow: "hidden",
        clipPath: leanPath(w, layer.h, layer.lean ? "both" : "none")
      }}
    >
      <WinFill
        winner={game.winner}
        look={(side) => {
          const { plate } = palette[side ?? "event"];
          // A map that has just been won was the one in play.
          const plain = current || game.winner ? undefined : "grayscale(1) brightness(0.55)";
          return (
            <div style={{ position: "absolute", inset: 0, background: plate }}>
              <Picture
                src={game.mapUrl}
                tint={side ? palette[side].fill : undefined}
                filter={side ? "brightness(0.8)" : plain}
              />
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  background: `linear-gradient(180deg, transparent 34%, ${plate}e0 74%, ${plate})`
                }}
              />
            </div>
          );
        }}
      />
      {game.score ? (
        <div style={line(172, 84)}>
          <LiveText text={`${game.score.a}:${game.score.b}`} size={size * 2.47} style={digits} />
        </div>
      ) : winner ? null : (
        <div style={line(game.mapName ? (current ? 212 : 172) : 128, 41)}>
          <FitText text={t("map", { number: game.position })} size={size * 0.94} style={small} />
        </div>
      )}
      {game.mapName ? (
        <div style={line(128, current ? 82 : 43)}>
          <LiveText text={game.mapName} size={nameSize} style={style} />
        </div>
      ) : null}
      {(["a", "b"] as const).map((side) => (
        <div
          key={side}
          style={{
            position: "absolute",
            left: bansLeft + (side === "a" ? 0 : share + 8 * k - (layer.lean ? banHeight * LEAN : 0)),
            top: bansTop,
            width: side === "a" ? share : bansWidth - share,
            height: banHeight
          }}
        >
          <BanTiles
            heroes={game.bans[side]}
            width={side === "a" ? share : bansWidth - share}
            height={banHeight}
            gap={8 * k}
            lean={layer.lean}
            color={palette[side].main}
            open={choosing(side)}
          />
        </div>
      ))}
    </div>
  );
}
