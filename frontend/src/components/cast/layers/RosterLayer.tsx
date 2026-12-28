import { useMemo } from "react";

import { resolveCastColor } from "@/lib/cast/palette";
import type { CastRosterLayer } from "@/types/cast.types";

import { FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { Picture } from "./Picture";
import { textStyle, useCastRender } from "./render-context";
import { RosterTiles } from "./RosterTiles";

/** The row this layer was drawn for; everything in a row scales with the size of the names. */
const DESIGN_ROW = 74;
const DESIGN_SIZE = 38;
const HERO = 62;
const HERO_GAP = 4;

/** One team, a row per player: role, rank, name, heroes. Or a portrait for each (`RosterTiles`). */
export function RosterLayer({ layer }: Readonly<{ layer: CastRosterLayer }>) {
  const { data, palette } = useCastRender();
  const captainColor = resolveCastColor(layer.captain_color, palette);
  const { soft } = palette[layer.side];
  const name = useMemo(() => textStyle({ ...layer.style, align: "left" }, palette), [layer.style, palette]);
  const captain = useMemo(() => ({ ...name, color: captainColor, fontWeight: 700 }), [name, captainColor]);
  const number = useMemo(
    () => ({ ...name, color: soft, fontWeight: 600, letterSpacing: "normal", fontVariantNumeric: "tabular-nums" }),
    [name, soft]
  );
  const players = data?.match?.teams[layer.side].players ?? [];
  if (players.length === 0) return null;
  if (layer.look === "tiles" || layer.look === "slants") {
    return (
      <LayerFrame layer={layer}>
        <RosterTiles layer={layer} players={players} />
      </LayerFrame>
    );
  }

  const row = Math.min((DESIGN_ROW * layer.style.size) / DESIGN_SIZE, layer.h / players.length);
  const k = row / DESIGN_ROW;
  const heroes = layer.show_heroes ? Math.max(...players.map((player) => player.heroUrls.length)) : 0;
  const hasRoles = layer.show_role && players.some((player) => player.roleIconUrl);
  const hasIcons = layer.show_rank && players.some((player) => player.rankIconUrl);
  const hasRanks = layer.show_rank && players.some((player) => player.rank !== null);

  return (
    <LayerFrame layer={layer}>
      {players.map((player, index) => (
        <div
          key={player.id}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: index * row,
            height: row,
            display: "flex",
            alignItems: "center"
          }}
        >
          {hasRoles ? (
            <div
              style={{
                flexShrink: 0,
                width: 34 * k,
                height: 34 * k,
                marginRight: 20 * k,
                background: player.roleIconUrl ? soft : undefined,
                WebkitMask: player.roleIconUrl
                  ? `url(${JSON.stringify(player.roleIconUrl)}) center / contain no-repeat`
                  : undefined
              }}
            />
          ) : null}
          {hasIcons ? (
            <div style={{ position: "relative", flexShrink: 0, width: 52 * k, height: 52 * k, marginRight: 18 * k }}>
              <Picture src={player.rankIconUrl} fit="contain" />
            </div>
          ) : null}
          <div style={{ flex: 1, minWidth: 0, height: "100%", marginRight: 16 * k }}>
            <FitText text={player.name} size={DESIGN_SIZE * k} style={player.captain ? captain : name} floor={0.6} />
          </div>
          {heroes > 0 ? (
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: HERO_GAP * k,
                flexShrink: 0,
                width: (heroes * (HERO + HERO_GAP) - HERO_GAP) * k
              }}
            >
              {player.heroUrls.map((url, hero) => (
                <div key={`${url}-${hero}`} style={{ position: "relative", width: HERO * k, height: HERO * k }}>
                  <Picture src={url} position="50% 15%" />
                </div>
              ))}
            </div>
          ) : null}
          {hasRanks ? (
            <div style={{ flexShrink: 0, width: 96 * k, height: "100%", marginLeft: 16 * k }}>
              {player.rank === null ? null : (
                <FitText text={String(player.rank)} size={32 * k} style={number} align="right" />
              )}
            </div>
          ) : null}
        </div>
      ))}
    </LayerFrame>
  );
}
