import type { CSSProperties } from "react";

import type { CastPlayer } from "@/hooks/cast/useCastData";
import { resolveCastColor } from "@/lib/cast/palette";
import type { CastRosterLayer } from "@/types/cast.types";

import { FitText } from "./FitText";
import { Picture } from "./Picture";
import { LEAN, leanPath, textStyle, useCastRender } from "./render-context";

/** How far a long name shrinks before it is cut. */
const NAME_FLOOR = 0.55;
/** The name under a portrait, against the size of its letters. */
const NAME_LINE = 2.7;

/** One team as portraits of the heroes its players play most, a name under each. */
export function RosterTiles({
  layer,
  players
}: Readonly<{ layer: CastRosterLayer; players: readonly CastPlayer[] }>) {
  const { palette } = useCastRender();
  const shades = palette[layer.side];
  const slanted = layer.look === "slants";
  const shift = slanted ? layer.h * LEAN : 0;
  const step = (layer.w - shift + layer.gap) / players.length;
  const width = step - layer.gap + shift;
  const { size } = layer.style;
  const line = size * NAME_LINE;
  const name = textStyle({ ...layer.style, align: slanted ? "center" : "left" }, palette);
  const captain = { ...name, color: resolveCastColor(layer.captain_color, palette) };
  // A print is black on white; else a hero stands on the team's own colour.
  const back = layer.gray
    ? "#ffffff"
    : slanted
      ? `linear-gradient(${shades.fill}, ${shades.dark} 58%, ${shades.plate} 86%)`
      : `linear-gradient(${shades.body}, ${shades.fill})`;

  const icon = (player: CastPlayer): CSSProperties => ({
    flexShrink: 0,
    width: size,
    height: size,
    background: player.captain ? captain.color : name.color,
    WebkitMask: `url(${JSON.stringify(player.roleIconUrl)}) center / contain no-repeat`
  });

  return players.map((player, index) => {
    const text = (
      <FitText
        text={player.name}
        size={size}
        style={player.captain ? captain : name}
        align={slanted ? "center" : "left"}
        floor={NAME_FLOOR}
      />
    );
    const hero = (
      <Portrait player={player} style={name} height={layer.h - line} gray={layer.gray} />
    );
    return (
      <div
        key={player.id}
        style={{
          position: "absolute",
          left: index * step,
          top: 0,
          width,
          height: layer.h,
          overflow: "hidden",
          clipPath: leanPath(width, layer.h, slanted ? "both" : "none")
        }}
      >
        {slanted ? (
          <>
            <div style={{ position: "absolute", inset: 0, background: back }} />
            <div
              style={{
                position: "absolute",
                left: (width - layer.h * 0.66) / 2 + shift * 0.12,
                top: layer.h * 0.07,
                width: layer.h * 0.66,
                height: layer.h * 0.66,
                WebkitMaskImage: "linear-gradient(#000 62%, transparent 97%)"
              }}
            >
              {hero}
            </div>
            {/* In the lower part of the slant, which stands left of its middle. */}
            <div
              style={{
                position: "absolute",
                left: shift * 0.12,
                bottom: layer.h * 0.04,
                width: width - shift * 1.12,
                display: "flex",
                flexDirection: "column",
                alignItems: "center"
              }}
            >
              {layer.show_role && player.roleIconUrl ? <div style={icon(player)} /> : null}
              <div style={{ width: "88%", height: size * 1.7 }}>{text}</div>
            </div>
          </>
        ) : (
          <>
            <div style={{ position: "absolute", inset: `0 0 ${line}px 0`, overflow: "hidden", background: back }}>
              {hero}
            </div>
            <div
              style={{
                position: "absolute",
                inset: "auto 0 0 0",
                height: line,
                display: "flex",
                alignItems: "center",
                gap: size * 0.38,
                padding: `0 ${size * 0.5}px`,
                boxSizing: "border-box",
                background: layer.row ? resolveCastColor(layer.row, palette) : undefined
              }}
            >
              {layer.show_role && player.roleIconUrl ? <div style={icon(player)} /> : null}
              <div style={{ flex: 1, minWidth: 0, height: "100%" }}>{text}</div>
            </div>
          </>
        )}
      </div>
    );
  });
}

/** The hero, or the first letter of the name for somebody the site has seen on none. */
function Portrait({
  player,
  style,
  height,
  gray
}: Readonly<{ player: CastPlayer; style: CSSProperties; height: number; gray: boolean }>) {
  const hero = player.heroUrls.at(0);
  if (hero) return <Picture src={hero} position="50% 20%" filter={gray ? "grayscale(1) contrast(1.35)" : undefined} />;
  return (
    <div style={{ height: "100%", opacity: 0.45 }}>
      <FitText
        text={player.name.slice(0, 1).toUpperCase()}
        size={height * 0.6}
        style={{ ...style, color: gray ? "#0d0d10" : "#ffffff", letterSpacing: "normal" }}
        align="center"
      />
    </div>
  );
}
