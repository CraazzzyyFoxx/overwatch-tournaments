import { DATA_SOURCES, DATA_TEXTS, type DataKey } from "@/lib/cast/layer-title";
import { CAST_WIDTH } from "@/lib/cast/scenes";
import { createLayer } from "@/lib/cast/template";
import type { CastAsset, CastLayer, CastSide, CastTextLayer } from "@/types/cast.types";
import { newLayerId } from "./layer-ids";

/** What «Data» offers, in the order of the menu. The words are `cast.layers.data.<key>`. */
export const DATA_GROUPS = [
  {
    key: "teams",
    items: ["name_a", "name_b", "logo_a", "logo_b", "hero_a", "hero_b", "roster_a", "roster_b"]
  },
  {
    key: "match",
    items: [
      "score_a",
      "score_b",
      "bans_a",
      "bans_b",
      "series",
      "board",
      "map_name",
      "map_picture",
      "turn",
      "stage"
    ]
  },
  {
    key: "tournament",
    items: ["tournament_name", "bracket", "cover", "tournament_logo", "community_logo", "sponsors"]
  },
  { key: "other", items: ["timer", "next_match", "shape"] }
] as const satisfies readonly { key: string; items: readonly DataKey[] }[];

const MARGIN = 80;
/** The left side's things start at the left margin, the right side's end at the right one. */
const onSide = (side: CastSide, w: number) => ({
  w,
  x: side === "a" ? MARGIN : CAST_WIDTH - MARGIN - w
});

/** A layer of the right kind, big enough to see and close to where such a thing usually stands. */
export function createDataLayer(key: DataKey): CastLayer {
  const id = newLayerId(key.replaceAll("_", "-"));
  const text = (
    value: string,
    init: Partial<CastTextLayer>,
    style: Partial<CastTextLayer["style"]>
  ): CastLayer => {
    const layer = createLayer("text", { id, text: value, ...init });
    return { ...layer, style: { ...layer.style, ...style } };
  };

  switch (key) {
    case "name_a":
    case "name_b": {
      const side = key === "name_a" ? "a" : "b";
      return text(
        DATA_TEXTS[key],
        { ...onSide(side, 600), h: 100 },
        { size: 72, weight: 900, color: side, align: side === "a" ? "left" : "right" }
      );
    }
    case "score_a":
    case "score_b": {
      const side = key === "score_a" ? "a" : "b";
      return text(
        DATA_TEXTS[key],
        { x: side === "a" ? 780 : 980, w: 160, h: 160 },
        { size: 140, weight: 900, color: side, align: "center" }
      );
    }
    case "map_name":
    case "stage":
    case "turn":
    case "tournament_name":
      return text(
        DATA_TEXTS[key],
        { w: 900, h: 70 },
        { size: 48, color: "event-body", align: "center" }
      );
    case "next_match":
      return text(
        DATA_TEXTS[key],
        { w: 1200, h: 90 },
        { size: 64, weight: 900, color: "event", align: "center" }
      );
    case "timer":
      return text(
        DATA_TEXTS[key],
        { w: 800, h: 300 },
        { size: 240, weight: 900, color: "event", align: "center" }
      );
    case "logo_a":
    case "logo_b":
      return createLayer("picture", {
        id,
        source: DATA_SOURCES[key],
        fit: "contain",
        h: 200,
        ...onSide(key === "logo_a" ? "a" : "b", 200)
      });
    case "hero_a":
    case "hero_b": {
      const side = key === "hero_a" ? "a" : "b";
      return createLayer("picture", {
        id,
        source: key,
        h: 600,
        ...onSide(side, 600),
        flip: side === "b"
      });
    }
    case "tournament_logo":
    case "community_logo":
      return createLayer("picture", { id, source: key, fit: "contain", w: 200, h: 200 });
    case "map_picture":
    case "cover":
      return createLayer("picture", { id, source: DATA_SOURCES[key], w: 960, h: 540 });
    case "bans_a":
    case "bans_b": {
      const side = key === "bans_a" ? "a" : "b";
      return createLayer("bans", { id, side, color: side, ...onSide(side, 220) });
    }
    case "roster_a":
    case "roster_b": {
      const side = key === "roster_a" ? "a" : "b";
      const layer = createLayer("roster", { id, side, captain_color: side, ...onSide(side, 760) });
      return { ...layer, style: { ...layer.style, color: `${side}-body` } };
    }
    case "series":
    case "board":
    case "bracket":
    case "sponsors":
    case "shape":
      return createLayer(key, { id });
  }
}

/** An uploaded picture or loop at its own proportions, no larger than the canvas leaves room for. */
export function createMediaLayer(
  asset: CastAsset,
  size: { w: number; h: number },
  room: { w: number; h: number }
): CastLayer {
  const scale = Math.min(1, room.w / size.w, room.h / size.h);
  return createLayer("media", {
    id: newLayerId(asset.kind),
    asset_id: asset.id,
    w: Math.max(1, Math.round(size.w * scale)),
    h: Math.max(1, Math.round(size.h * scale))
  });
}
