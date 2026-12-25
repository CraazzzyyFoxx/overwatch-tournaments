import type { CSSProperties } from "react";
import { useTranslations } from "next-intl";

import type { CastData } from "@/hooks/cast/useCastData";
import { inkOn, resolveCastColor } from "@/lib/cast/palette";
import { winnerFirst, type CastResult, type CastStatRow } from "@/lib/cast/result";
import type { CastResultLayer, CastSide } from "@/types/cast.types";

import { FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { Picture } from "./Picture";
import { textStyle, useCastRender } from "./render-context";

/** The table this layer was drawn for: two teams of five in a box 960 wide. */
const DESIGN = { width: 960, players: 10, head: 60, row: 72, between: 42, column: 142 };
/** A row of a map or of the champion's player: as tall as its box allows, up to this share of its width. */
const BIG_ROW = 0.185;
/** How far a long name shrinks before it is cut. */
const NAME_FLOOR = 0.6;

type Match = NonNullable<CastData["match"]>;
type Props<T> = Readonly<{ layer: CastResultLayer; match: Match } & T>;

/** The players of the last map, the maps of the series or the champion. */
export function ResultLayer({ layer }: Readonly<{ layer: CastResultLayer }>) {
  const { data } = useCastRender();
  const { result, match } = data ?? {};
  if (!result || !match) return null;
  const { kind, winner, stats } = result;
  if (kind === "champion" && winner && match.teams[winner].players.length > 0) {
    return <Champion layer={layer} match={match} side={winner} />;
  }
  if (kind !== "champion" && stats) return <Players layer={layer} match={match} stats={stats} winner={winner} />;
  return match.games.length > 0 ? <Maps layer={layer} match={match} /> : null;
}

/** The style's own text, and its numbers. */
function useTexts(layer: CastResultLayer) {
  const { palette } = useCastRender();
  const text = textStyle({ ...layer.style, align: "left" }, palette);
  const digits: CSSProperties = { ...text, fontWeight: 700, letterSpacing: "normal", fontVariantNumeric: "tabular-nums" };
  return { palette, text, digits, row: resolveCastColor(layer.row, palette) };
}

function Portrait({ src, size }: Readonly<{ src: string | null; size: number }>) {
  return (
    <div style={{ position: "relative", flexShrink: 0, width: size, height: size, overflow: "hidden" }}>
      <Picture src={src} position="50% 15%" />
    </div>
  );
}

function Players({
  layer,
  match,
  stats,
  winner
}: Props<{ stats: NonNullable<CastResult["stats"]>; winner: CastSide | null }>) {
  const { palette, text, digits, row } = useTexts(layer);
  const sides = (winner === "b" ? (["b", "a"] as const) : (["a", "b"] as const)).filter(
    (side) => stats.rows[side].length > 0
  );
  const rows = Math.max(DESIGN.players, stats.rows.a.length + stats.rows.b.length);
  const k = Math.max(
    0.1,
    Math.min(
      layer.w / DESIGN.width,
      (layer.h - layer.gap * (rows - 2)) / (2 * DESIGN.head + DESIGN.between + rows * DESIGN.row)
    )
  );
  const size = layer.style.size * k;
  const cell: CSSProperties = { flexShrink: 0, width: DESIGN.column * k, height: "100%", paddingLeft: 8 * k };

  const line = (player: CastStatRow, index: number) => {
    const fill = player.best ? palette.focus.main : row;
    const ink = player.best ? { color: inkOn(fill, palette.focus.plate) } : null;
    return (
      <div
        key={player.id}
        style={{
          display: "flex",
          height: DESIGN.row * k,
          marginTop: index > 0 ? layer.gap : 0,
          paddingRight: 10 * k,
          background: fill
        }}
      >
        <Portrait src={player.heroUrl} size={DESIGN.row * k} />
        <div style={{ flex: 1, minWidth: 0, margin: `0 ${12 * k}px 0 ${20 * k}px` }}>
          <FitText
            text={player.name}
            size={size}
            style={{ ...text, ...ink, ...(player.best ? { fontWeight: 900 } : null) }}
            floor={NAME_FLOOR}
          />
        </div>
        {player.values.map((value, column) => (
          <div key={stats.columns[column]} style={cell}>
            <FitText text={value} size={size} style={{ ...digits, ...ink }} align="right" />
          </div>
        ))}
      </div>
    );
  };

  return (
    <LayerFrame layer={layer}>
      {sides.map((side, index) => (
        <div key={side} style={{ marginTop: index > 0 ? DESIGN.between * k : 0 }}>
          <div style={{ display: "flex", height: DESIGN.head * k, paddingRight: 10 * k, paddingBottom: 4 * k }}>
            <div style={{ flex: 1, minWidth: 0, marginRight: 12 * k }}>
              <FitText
                text={match.teams[side].name}
                size={size * 1.18}
                style={{ ...text, color: palette[side].main, fontWeight: 900 }}
                floor={NAME_FLOOR}
              />
            </div>
            {index === 0
              ? stats.columns.map((column) => (
                  <div key={column} style={{ ...cell, opacity: 0.65 }}>
                    <FitText text={column} size={size * 0.7} style={{ ...digits, fontWeight: 600 }} align="right" />
                  </div>
                ))
              : null}
          </div>
          {stats.rows[side].map((row, index) => line(row, index))}
        </div>
      ))}
    </LayerFrame>
  );
}

/** The height of one of `count` big rows, and what its texts scale by. */
function bigRow(layer: CastResultLayer, count: number) {
  const height = Math.max(1, Math.min((layer.h - layer.gap * (count - 1)) / count, layer.w * BIG_ROW));
  return { height, size: (layer.style.size * height) / 118, pad: height * 0.2 };
}

function Champion({ layer, match, side }: Props<{ side: CastSide }>) {
  const { text, row } = useTexts(layer);
  const { players } = match.teams[side];
  const { height, size, pad } = bigRow(layer, players.length);
  return (
    <LayerFrame layer={layer}>
      {players.map((player, index) => (
        <div
          key={player.id}
          style={{ display: "flex", height, marginTop: index > 0 ? layer.gap : 0, background: row }}
        >
          {player.heroUrls.length > 0 ? <Portrait src={player.heroUrls[0]} size={height} /> : null}
          <div style={{ flex: 1, minWidth: 0, margin: `0 ${pad}px` }}>
            <FitText text={player.name} size={size} style={{ ...text, fontWeight: 900 }} floor={NAME_FLOOR} />
          </div>
          {player.heroUrls.slice(1).map((url, hero) => (
            <Portrait key={`${url}-${hero}`} src={url} size={height} />
          ))}
        </div>
      ))}
    </LayerFrame>
  );
}

function Maps({ layer, match }: Props<unknown>) {
  const t = useTranslations("cast.render");
  const { palette, text, digits, row } = useTexts(layer);
  const { height, size, pad } = bigRow(layer, match.games.length);
  return (
    <LayerFrame layer={layer}>
      {match.games.map(({ position, mapName, mapUrl, state, winner, score }, index) => {
        const done = state === "done";
        const number = t("map", { number: position });
        return (
          <div
            key={position}
            style={{
              display: "flex",
              height,
              marginTop: index > 0 ? layer.gap : 0,
              background: row,
              opacity: done ? 1 : 0.5
            }}
          >
            <div style={{ position: "relative", flexShrink: 0, width: height, overflow: "hidden" }}>
              <Picture src={mapUrl} tint={winner ? palette[winner].fill : undefined} filter={done ? undefined : "grayscale(1)"} />
            </div>
            <div
              style={{
                flex: 1,
                minWidth: 0,
                margin: `0 ${pad}px`,
                display: "flex",
                flexDirection: "column",
                justifyContent: "center"
              }}
            >
              {mapName ? (
                <div style={{ height: height * 0.26, opacity: 0.65 }}>
                  <FitText text={number} size={size * 0.62} style={{ ...digits, fontWeight: 600 }} />
                </div>
              ) : null}
              <div style={{ height: height * 0.42 }}>
                <FitText text={mapName ?? number} size={size} style={text} floor={0.5} />
              </div>
            </div>
            {done ? (
              <div style={{ flexShrink: 0, width: layer.w * 0.22 }}>
                <FitText
                  text={winner ? match.teams[winner].name : t("result.draw")}
                  size={size}
                  style={{ ...text, fontWeight: 900, ...(winner ? { color: palette[winner].main } : null) }}
                  align="right"
                  floor={NAME_FLOOR}
                />
              </div>
            ) : null}
            {score ? (
              <div style={{ flexShrink: 0, width: height * 0.75, margin: `0 ${pad}px` }}>
                <FitText text={winnerFirst(score, winner)} size={size * 1.4} style={{ ...digits, fontWeight: 900 }} align="right" />
              </div>
            ) : (
              <div style={{ flexShrink: 0, width: pad }} />
            )}
          </div>
        );
      })}
    </LayerFrame>
  );
}
