import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import type {
  CastBansLayer,
  CastBox,
  CastColor,
  CastLayer,
  CastPictureLayer,
  CastShapeLayer,
  CastTextLayer,
  CastTextStyle
} from "@/types/cast.types";

type LayerOf<T extends CastLayer["type"]> = Extract<CastLayer, { type: T }>;
type LayerInit<T extends CastLayer["type"]> = { id: string } & Partial<Omit<LayerOf<T>, "type">> &
  (T extends "media" ? { asset_id: number } : unknown);

const BOX: CastBox = {
  fill: null,
  fill_to: null,
  angle: 90,
  radius: 0,
  lean: "none",
  fade: "none",
  fade_size: 45,
  mirror: false
};

export const TEXT_STYLE: CastTextStyle = {
  font: "onest",
  size: 40,
  weight: 700,
  color: "#ffffff",
  align: "left",
  uppercase: false,
  spacing: 0,
  lean: false,
  shadow: false,
  glow: false,
  fit: "shrink"
};

const IMAGE = { fit: "cover", focus_x: 50, focus_y: 50, gray: false, flip: false } as const;

/** Everything a fresh layer of each kind needs besides its id and place. */
const DEFAULTS: { [T in CastLayer["type"]]: Partial<Omit<LayerOf<T>, "type">> & { w: number; h: number } } = {
  text: { w: 600, h: 80, text: "", wrap: false, style: TEXT_STYLE },
  shape: { w: 600, h: 120, box: { ...BOX, fill: "event-plate" } },
  media: { w: 640, h: 360, ...IMAGE, fit: "contain" },
  picture: { w: 640, h: 360, source: "cover", ...IMAGE },
  bans: { w: 220, h: 88, side: "a", gap: 6, lean: false, color: "a" },
  series: { w: 640, h: 60, gap: 4, lean: false, style: { ...TEXT_STYLE, size: 28, color: "event-body" } },
  roster: {
    w: 760,
    h: 370,
    side: "a",
    look: "rows",
    gap: 6,
    row: null,
    gray: false,
    style: { ...TEXT_STYLE, size: 38, weight: 400, color: "a-body" },
    captain_color: "a",
    show_role: true,
    show_rank: true,
    show_heroes: true
  },
  board: { w: 1760, h: 640, gap: 10, lean: false, style: { ...TEXT_STYLE, size: 34, weight: 900, color: "event-body" } },
  bracket: {
    w: 1800,
    h: 810,
    style: { ...TEXT_STYLE, size: 19, weight: 600 },
    card: "#14161e",
    card_asset_id: null,
    live_asset_id: null,
    live_color: "#ffffff",
    strip: "event-soft",
    score: "transparent",
    winner: "event",
    loser_opacity: 0.42,
    footer: true,
    lines: "#ffffff5c",
    paths: true,
    rounds: "transparent",
    rounds_color: "#ffffff"
  },
  sponsors: { w: 1200, h: 120, gap: 40, align: "center" },
  banner: { w: 1300, h: 190, style: { ...TEXT_STYLE, size: 68, weight: 900, spacing: -2 }, fill: null },
  result: { w: 960, h: 920, gap: 6, style: { ...TEXT_STYLE, size: 32, weight: 600 }, row: "#171922" },
  mvp: { w: 780, h: 420, style: { ...TEXT_STYLE, size: 64, weight: 900, spacing: -2 }, fill: null },
  picks: { w: 600, h: 520, rows: 5, gap: 8, style: { ...TEXT_STYLE, size: 34 }, row: "#171922" },
  casters: { w: 1660, h: 560, look: "frames", gap: 40, style: { ...TEXT_STYLE, size: 44, weight: 900 }, row: "event-plate" },
  teams: {
    w: 1760,
    h: 800,
    look: "cards",
    gap: 28,
    style: { ...TEXT_STYLE, size: 30, weight: 900 },
    row: "#171922",
    row_color: "#ffffff"
  }
};

/** A complete layer of one kind: `init` over sensible defaults, in the middle of the canvas unless placed. */
export function createLayer<T extends CastLayer["type"]>(type: T, init: LayerInit<T>): LayerOf<T> {
  const layer = {
    name: null,
    opacity: 1,
    hidden: false,
    locked: false,
    box: BOX,
    ...DEFAULTS[type],
    ...init,
    type
  };
  return {
    x: Math.round((CAST_WIDTH - layer.w) / 2),
    y: Math.round((CAST_HEIGHT - layer.h) / 2),
    ...layer
  } as unknown as LayerOf<T>;
}

// ── short hands of the platform's own scenes ───────────────────────────────

/** x, y, w, h */
export type Rect = [x: number, y: number, w: number, h: number];
export const place = ([x, y, w, h]: Rect) => ({ x, y, w, h });

export const shape = (id: string, rect: Rect, box: Partial<CastBox>, rest: Partial<CastShapeLayer> = {}) =>
  createLayer("shape", { id, ...place(rect), box: { ...BOX, ...box }, ...rest });

export const picture = (
  id: string,
  source: CastPictureLayer["source"],
  rect: Rect,
  box: Partial<CastBox> = {},
  rest: Partial<CastPictureLayer> = {}
) => createLayer("picture", { id, source, ...place(rect), box: { ...BOX, ...box }, ...rest });

export const text = (
  id: string,
  value: string,
  rect: Rect,
  color: CastColor,
  style: Partial<CastTextStyle>,
  rest: Partial<CastTextLayer> = {}
) => createLayer("text", { id, text: value, ...place(rect), style: { ...TEXT_STYLE, color, ...style }, ...rest });

export const bans = (id: string, side: CastBansLayer["side"], rect: Rect) =>
  createLayer("bans", { id, side, color: side, ...place(rect) });

export const right = { align: "right" } as const;
export const NIGHT = "#0c0d12";
