import { DATA_SOURCES, DATA_TEXTS, type DataKey } from "@/lib/cast/layer-title";
import { CAST_WIDTH } from "@/lib/cast/scenes";
import { createLayer, place } from "@/lib/cast/layer-factory";
import { createBanner } from "@/lib/cast/template";
import type {
  CastAsset,
  CastLayer,
  CastSceneKey,
  CastSide,
  CastTextLayer
} from "@/types/cast.types";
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
    items: ["tournament_name", "teams", "bracket", "cover", "tournament_logo", "community_logo", "sponsors"]
  },
  {
    key: "result",
    items: ["winner", "result_title", "result_score", "result", "mvp", "result_map"]
  },
  {
    key: "draft",
    items: [
      "draft_title",
      "draft_player",
      "draft_turn",
      "draft_timer",
      "picks",
      "pick_hero_1",
      "pick_hero_2",
      "pick_role"
    ]
  },
  { key: "other", items: ["casters", "timer", "countdown", "next_match", "banner", "shape"] }
] as const satisfies readonly { key: string; items: readonly DataKey[] }[];

const MARGIN = 80;
/** The left side's things start at the left margin, the right side's end at the right one. */
const onSide = (side: CastSide, w: number) => ({
  w,
  x: side === "a" ? MARGIN : CAST_WIDTH - MARGIN - w
});

/**
 * A layer of the right kind, big enough to see and close to where such a thing
 * usually stands. The parts of “Results” and “Draft” stand side by side as on
 * the platform's own scenes, so several added in a row do not cover each other.
 */
export function createDataLayer(key: DataKey, scene: CastSceneKey): CastLayer {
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
    case "result_title":
      return text(DATA_TEXTS[key], place([60, 50, 780, 56]), {
        size: 40,
        weight: 600,
        color: "focus-body"
      });
    case "winner":
      return text(DATA_TEXTS[key], place([60, 110, 780, 130]), {
        size: 110,
        weight: 900,
        color: "focus"
      });
    case "result_score":
      return text(DATA_TEXTS[key], place([60, 240, 780, 220]), {
        size: 180,
        weight: 900,
        color: "focus"
      });
    case "draft_player":
      return text(DATA_TEXTS[key], place([60, 680, 1080, 170]), {
        size: 140,
        weight: 900,
        color: "focus"
      });
    case "draft_title":
      return text(DATA_TEXTS[key], place([1260, 60, 600, 56]), { size: 40, weight: 900 });
    case "draft_turn":
      return text(DATA_TEXTS[key], place([1260, 780, 600, 50]), { size: 34 });
    case "draft_timer":
      return text(DATA_TEXTS[key], place([1260, 840, 600, 170]), { size: 140, weight: 900 });
    case "timer":
    case "countdown":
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
    case "result_map":
      return createLayer("picture", { id, source: key, ...place([0, 0, 900, 590]) });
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
    case "pick_hero_1":
      return createLayer("picture", { id, source: key, ...place([0, 0, 600, 640]) });
    case "pick_hero_2":
      return createLayer("picture", { id, source: key, ...place([600, 0, 600, 640]) });
    case "pick_role":
      return createLayer("picture", { id, source: key, fit: "contain", ...place([60, 884, 60, 60]) });
    case "result":
      return createLayer(key, { id, ...place([900, 60, 960, 960]) });
    case "mvp":
      return createLayer(key, { id, ...place([60, 600, 780, 420]) });
    case "picks":
      return createLayer(key, { id, ...place([1260, 190, 600, 520]) });
    case "banner":
      return createBanner(id, scene);
    case "series":
    case "board":
    case "bracket":
    case "sponsors":
    case "shape":
    case "casters":
    case "teams":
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
