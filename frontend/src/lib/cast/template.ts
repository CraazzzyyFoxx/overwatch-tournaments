import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import type {
  CastBansLayer,
  CastBox,
  CastColor,
  CastLayer,
  CastPictureLayer,
  CastScene,
  CastShapeLayer,
  CastStyleDocument,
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
  fade_size: 45
};

const TEXT_STYLE: CastTextStyle = {
  font: "onest",
  size: 40,
  weight: 700,
  color: "#ffffff",
  align: "left",
  uppercase: false,
  spacing: 0,
  lean: false,
  shadow: false,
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
  sponsors: { w: 1200, h: 120, gap: 40, align: "center" }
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

// ── the platform's own look ─────────────────────────────────────────────────

/** x, y, w, h */
type Rect = [x: number, y: number, w: number, h: number];
const place = ([x, y, w, h]: Rect) => ({ x, y, w, h });

const shape = (id: string, rect: Rect, box: Partial<CastBox>, rest: Partial<CastShapeLayer> = {}) =>
  createLayer("shape", { id, ...place(rect), box: { ...BOX, ...box }, ...rest });

const picture = (
  id: string,
  source: CastPictureLayer["source"],
  rect: Rect,
  box: Partial<CastBox> = {},
  rest: Partial<CastPictureLayer> = {}
) => createLayer("picture", { id, source, ...place(rect), box: { ...BOX, ...box }, ...rest });

const text = (
  id: string,
  value: string,
  rect: Rect,
  color: CastColor,
  style: Partial<CastTextStyle>,
  rest: Partial<CastTextLayer> = {}
) => createLayer("text", { id, text: value, ...place(rect), style: { ...TEXT_STYLE, color, ...style }, ...rest });

const bans = (id: string, side: CastBansLayer["side"], rect: Rect) =>
  createLayer("bans", { id, side, color: side, ...place(rect) });

const right = { align: "right" } as const;
const NIGHT = "#0c0d12";

const MATCH: CastScene = {
  background: null,
  layers: [
    shape("plate-a", [0, 22, 600, 88], { fill: "a-plate" }),
    shape("shade-a", [0, 22, 378, 88], { fill: "a-dark", fill_to: "a-plate" }),
    picture("hero-a", "hero_a", [-6, 22, 230, 88], { fade: "right", fade_size: 55 }, { focus_y: 46 }),
    text("name-a", "{team_a}", [206, 22, 296, 86], "a", { size: 50, weight: 900, spacing: -1 }, { wrap: true }),
    text("score-a", "{score_a}", [506, 22, 60, 84], "a", { size: 82, weight: 900, spacing: -3, ...right }),
    // Under the bans, so the bar has no holes before the first of them.
    shape("bans-plate-a", [600, 22, 108, 88], { fill: "#120e0f" }),
    bans("bans-a", "a", [600, 22, 108, 88]),
    shape("plate-b", [1320, 22, 600, 88], { fill: "b-plate" }),
    shape("shade-b", [1542, 22, 378, 88], { fill: "b-dark", fill_to: "b-plate", angle: 270 }),
    picture("hero-b", "hero_b", [1696, 22, 230, 88], { fade: "left", fade_size: 55 }, { focus_y: 46, flip: true }),
    text("name-b", "{team_b}", [1418, 22, 296, 86], "b", { size: 50, weight: 900, spacing: -1, ...right }, { wrap: true }),
    text("score-b", "{score_b}", [1354, 22, 60, 84], "b", { size: 82, weight: 900, spacing: -3 }),
    shape("bans-plate-b", [1212, 22, 108, 88], { fill: "#120e0f" }),
    bans("bans-b", "b", [1212, 22, 108, 88]),
    shape("plate-center", [708, 22, 504, 88], { fill: "#120e0f" }),
    createLayer("series", {
      id: "maps",
      ...place([708, 22, 504, 48]),
      style: { ...TEXT_STYLE, size: 25, color: "event-body" }
    }),
    text("info", "{tournament}. {round}, {format}", [732, 76, 456, 27], "event-body", {
      size: 21,
      weight: 600,
      align: "center"
    })
  ]
};

const ROSTERS: CastScene = {
  background: NIGHT,
  layers: [
    shape("half-a", [0, 0, 1060, 1080], { fill: "a-fill", lean: "right" }),
    shape("half-a-shade", [0, 0, 1060, 1080], { fill: "transparent", fill_to: "a-dark", lean: "right" }, { opacity: 0.55 }),
    picture("hero-a", "hero_a", [0, 0, 760, 760], { fade: "right", fade_size: 38 }),
    shape("top-a", [0, 0, 1060, 260], { fill: "a-plate", fill_to: "transparent", angle: 180, lean: "right" }),
    shape("bottom-a", [0, 330, 994, 230], { fill: "transparent", fill_to: "a-plate", angle: 180, lean: "right" }),
    shape("floor-a", [0, 560, 948, 520], { fill: "a-plate", lean: "right" }),
    shape("half-b", [860, 0, 1060, 1080], { fill: "b-fill", lean: "left" }),
    shape(
      "half-b-shade",
      [860, 0, 1060, 1080],
      { fill: "transparent", fill_to: "b-dark", angle: 270, lean: "left" },
      { opacity: 0.55 }
    ),
    picture("hero-b", "hero_b", [1160, 0, 760, 760], { fade: "left", fade_size: 38 }, { flip: true }),
    shape("top-b", [1024, 0, 896, 260], { fill: "b-plate", fill_to: "transparent", angle: 180, lean: "left" }),
    shape("bottom-b", [964, 330, 956, 230], { fill: "transparent", fill_to: "b-plate", angle: 180, lean: "left" }),
    shape("floor-b", [860, 560, 1060, 520], { fill: "b-plate", lean: "left" }),
    text("tournament", "{tournament}", [80, 54, 800, 55], "a", { size: 52, weight: 900, spacing: -1 }),
    text("round", "{round}, {format}", [80, 109, 800, 43], "a-body", { size: 34, weight: 600 }),
    text("map-number", "{map_number}", [1240, 54, 600, 55], "b", { size: 52, weight: 900, spacing: -1, ...right }),
    text("map", "{map}", [1240, 109, 600, 43], "b-body", { size: 34, weight: 600, ...right }),
    text("name-a", "{team_a}", [80, 501, 616, 132], "a", { size: 104, weight: 900, spacing: -4 }, { wrap: true }),
    text("score-a", "{score_a}", [716, 440, 190, 230], "a", { size: 180, weight: 900, spacing: -8 }),
    text("name-b", "{team_b}", [1080, 501, 616, 132], "b", { size: 104, weight: 900, spacing: -4 }, { wrap: true }),
    text("score-b", "{score_b}", [1710, 440, 130, 230], "b", { size: 180, weight: 900, spacing: -8, ...right }),
    createLayer("roster", { id: "roster-a", ...place([80, 640, 760, 370]) }),
    createLayer("roster", {
      id: "roster-b",
      ...place([1080, 640, 760, 370]),
      side: "b",
      captain_color: "b",
      style: { ...TEXT_STYLE, size: 38, weight: 400, color: "b-body" }
    })
  ]
};

const BANS: CastScene = {
  background: NIGHT,
  layers: [
    text("name-a", "{team_a}", [80, 52, 640, 117], "a", { size: 92, weight: 900, spacing: -3 }, { wrap: true }),
    text("name-b", "{team_b}", [1200, 52, 640, 117], "b", { size: 92, weight: 900, spacing: -3, ...right }, { wrap: true }),
    text("score-a", "{score_a}", [736, 20, 180, 192], "a", { size: 150, weight: 900, spacing: -6, ...right }),
    text("colon", ":", [916, 20, 90, 192], "#5b6070", { size: 150, weight: 900, spacing: -6, align: "center" }),
    text("score-b", "{score_b}", [1003, 20, 180, 192], "b", { size: 150, weight: 900, spacing: -6 }),
    createLayer("board", { id: "maps", ...place([80, 232, 1760, 640]) }),
    // Whoever acts gets the big line and the clock on their own side; the other side keeps what it did last.
    text("time-a", "{turn_time_a}", [80, 916, 214, 104], "a", { size: 104, weight: 900, spacing: -4 }),
    text("turn-a", "{turn_a}", [306, 957, 640, 59], "a", { size: 46 }),
    text("last-a", "{last_a}", [80, 966, 700, 49], "a", { size: 38, weight: 600 }),
    text("time-b", "{turn_time_b}", [1626, 916, 214, 104], "b", { size: 104, weight: 900, spacing: -4, ...right }),
    text("turn-b", "{turn_b}", [974, 957, 640, 59], "b", { size: 46, ...right }),
    text("last-b", "{last_b}", [1140, 966, 700, 49], "b", { size: 38, weight: 600, ...right })
  ]
};

const BRACKET: CastScene = {
  background: NIGHT,
  layers: [
    // The tournament's own top lies under the two halves: it shows when there is no match, because then they are not drawn.
    picture("cover", "cover", [964, 0, 956, 212], {}, { focus_y: 27 }),
    picture("logo", "tournament_logo", [60, 46, 120, 120], { radius: 18 }),
    text("tournament", "{tournament}", [212, 44, 700, 74], "#ffffff", { size: 70, weight: 900, spacing: -1 }),
    text("stage", "{stage}", [212, 122, 700, 40], "#a7afbf", { size: 30, weight: 600 }),
    shape("half-a", [0, 0, 956, 212], { fill: "a-plate" }),
    shape("light-a", [0, 0, 326, 212], { fill: "a-fill", fill_to: "a-dark" }),
    shape("shade-a", [326, 0, 424, 212], { fill: "a-dark", fill_to: "a-plate" }),
    picture("hero-a", "hero_a", [-20, 0, 400, 212], { fade: "right", fade_size: 45 }, { focus_y: 35 }),
    text("name-a", "{team_a}", [384, 42, 406, 92], "a", { size: 78, weight: 900, spacing: -2 }),
    text("score-a", "{score_a}", [800, 26, 130, 124], "a", { size: 132, weight: 900, spacing: -5, ...right }),
    text("event", "{tournament}, {stage}", [384, 140, 546, 42], "a-body", { size: 27, weight: 600 }),
    shape("half-b", [964, 0, 956, 212], { fill: "b-plate" }),
    shape("light-b", [1594, 0, 326, 212], { fill: "b-fill", fill_to: "b-dark", angle: 270 }),
    shape("shade-b", [1170, 0, 424, 212], { fill: "b-dark", fill_to: "b-plate", angle: 270 }),
    picture("hero-b", "hero_b", [1540, 0, 400, 212], { fade: "left", fade_size: 45 }, { focus_y: 35, flip: true }),
    text("name-b", "{team_b}", [1130, 42, 406, 92], "b", { size: 78, weight: 900, spacing: -2, ...right }),
    text("score-b", "{score_b}", [990, 26, 130, 124], "b", { size: 132, weight: 900, spacing: -5 }),
    text("round", "{round}, {format}", [990, 140, 546, 42], "b-body", { size: 27, weight: 600, ...right }),
    createLayer("bracket", { id: "bracket", ...place([60, 240, 1800, 810]) })
  ]
};

const PAUSE: CastScene = {
  background: "event-plate",
  layers: [
    shape("side", [700, 0, 1220, 1080], { fill: "event-dark", lean: "left" }),
    picture("cover", "cover", [700, 0, 1220, 1080], { lean: "left" }, { focus_x: 62 }),
    shape("stripe", [676, 0, 240, 1080], { fill: "event", lean: "both" }),
    picture("logo", "community_logo", [80, 72, 84, 84], { radius: 20 }),
    text("tournament", "{tournament}", [190, 88, 620, 54], "event-body", { size: 42, weight: 600 }),
    text("back-in", "{back_in}", [80, 300, 660, 64], "event-body", { size: 50, weight: 600 }),
    text("timer", "{timer}", [70, 328, 660, 344], "event", { size: 270, weight: 900, spacing: -14 }),
    text("next-up", "{next_up}", [80, 764, 600, 46], "event-soft", { size: 36, weight: 600 }),
    text("next-team-a", "{next_team_a}", [80, 816, 590, 74], "event", { size: 66, weight: 900, spacing: -2 }),
    text("next-team-b", "{next_team_b}", [80, 890, 590, 74], "event", { size: 66, weight: 900, spacing: -2 })
  ]
};

const AUTO_COLORS = { a: null, b: null, event: null };

/** What a community without a style of its own broadcasts, and the sample new styles start from. */
export const TEMPLATE_DOCUMENT: CastStyleDocument = {
  version: 1,
  colors: AUTO_COLORS,
  scenes: { match: MATCH, rosters: ROSTERS, bans: BANS, bracket: BRACKET, pause: PAUSE }
};

const blank = (background: CastScene["background"]): CastScene => ({ background, layers: [] });

export const BLANK_DOCUMENT: CastStyleDocument = {
  version: 1,
  colors: AUTO_COLORS,
  scenes: {
    match: blank(null),
    rosters: blank("event-plate"),
    bans: blank("event-plate"),
    bracket: blank("event-plate"),
    pause: blank("event-plate")
  }
};
