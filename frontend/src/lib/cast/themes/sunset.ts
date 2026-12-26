import { bans, createLayer, picture, place, right, shape, text, TEXT_STYLE, type Rect } from "@/lib/cast/layer-factory";
import type { CastScene, CastSceneKey, CastTextLayer, CastTextStyle } from "@/types/cast.types";

/** What everything stands on over the smoke, the white strips of names and the ink on them. */
const PLATE = "#120b10ee";
const PAPER = "#fffffff2";
const INK = "#1d1015";
const WHITE = "#ffffff";
const FAINT = "#ffffffd9";

const WIDE = { font: "wide", weight: 900, uppercase: true, spacing: -1 } as const;
const center = { align: "center" } as const;
const wide = (
  id: string,
  value: string,
  rect: Rect,
  size: number,
  style: Partial<CastTextStyle> = {},
  rest: Partial<CastTextLayer> = {}
) => text(id, value, rect, style.color ?? WHITE, { ...WIDE, size, spacing: -Math.round(size / 50), ...style }, rest);
const plain = (id: string, value: string, rect: Rect, size: number, style: Partial<CastTextStyle> = {}) =>
  text(id, value, rect, style.color ?? FAINT, { size, weight: 600, ...style });

const banner = (rect: Rect, align: CastTextStyle["align"] = "left") =>
  createLayer("banner", {
    id: "banner",
    ...place(rect),
    fill: PLATE,
    style: { ...TEXT_STYLE, ...WIDE, size: 46, align },
    box: shape("banner", rect, { radius: 14 }).box
  });

/** Below: the match on the left, the tournament on the right. */
const footer = (label: string) => [
  createLayer("sponsors", { id: "sponsors", ...place([360, 762, 1200, 88]) }),
  plain("next-label", label, [90, 896, 860, 44], 34, { shadow: true }),
  wide("next", "{next_pair}", [90, 942, 860, 62], 44, { uppercase: false, shadow: true }),
  plain("community", "{community}", [970, 896, 860, 44], 34, { shadow: true, ...right }),
  wide("tournament", "{tournament}", [970, 942, 860, 62], 44, { uppercase: false, shadow: true, ...right })
];

const SOON: CastScene = {
  background: "event-plate",
  backdrop: "sun",
  layers: [
    picture("logo", "community_logo", [890, 84, 140, 140], { radius: 30 }),
    wide("title", "{soon}", [90, 370, 1740, 170], 158, { glow: true, shadow: true, ...center }),
    wide("timer", "{countdown}", [460, 556, 1000, 130], 120, { shadow: true, ...center }),
    ...footer("{first_label}"),
    banner([560, 716, 800, 150], "center")
  ]
};

const PAUSE: CastScene = {
  background: "event-plate",
  backdrop: "sun",
  layers: [
    picture("logo", "community_logo", [890, 84, 140, 140], { radius: 30 }),
    wide("back-in", "{back_in}", [90, 318, 1740, 90], 76, { glow: true, shadow: true, ...center }),
    wide("timer", "{timer}", [260, 420, 1400, 250], 244, { glow: true, shadow: true, ...center }),
    ...footer("{next_label}"),
    banner([560, 716, 800, 150], "center")
  ]
};

const CASTERS: CastScene = {
  background: "event-plate",
  backdrop: "dusk",
  layers: [
    wide("title", "{casters_title}", [90, 96, 1740, 100], 84, { shadow: true, ...center }),
    createLayer("casters", {
      id: "casters",
      ...place([130, 250, 1660, 560]),
      gap: 60,
      row: "#120b10",
      style: { ...TEXT_STYLE, ...WIDE, size: 42 },
      box: shape("casters", [0, 0, 1, 1], { radius: 14 }).box
    }),
    plain("next", "{next_label}: {next_pair}", [90, 914, 1740, 56], 40, { color: WHITE, shadow: true, ...center }),
    banner([560, 850, 800, 150], "center")
  ]
};

const TEAMS: CastScene = {
  background: "event-plate",
  backdrop: "dusk",
  layers: [
    wide("title", "{teams_title}", [90, 72, 1000, 90], 76, { shadow: true }),
    plain("community", "{community}", [1110, 66, 720, 42], 32, { shadow: true, ...right }),
    wide("tournament", "{tournament}", [1110, 108, 720, 58], 42, { uppercase: false, shadow: true, ...right }),
    createLayer("teams", {
      id: "teams",
      ...place([90, 200, 1740, 800]),
      row: PAPER,
      row_color: INK,
      style: { ...TEXT_STYLE, ...WIDE, size: 28, shadow: true }
    }),
    banner([90, 880, 900, 150])
  ]
};

/** One team over the whole width: its name and score, then a hero for each player. */
const team = (side: "a" | "b", y: number) => [
  shape(`plate-${side}`, [90, y, 1740, 424], { fill: PLATE }),
  shape(`line-${side}`, [90, y + 424, 1740, 8], { fill: `${side}-fill` }),
  wide(`name-${side}`, `{team_${side}}`, [122, y + 26, 290, 120], 50, {}, { wrap: true }),
  wide(`score-${side}`, `{score_${side}}`, [122, y + 220, 290, 190], 190, { color: side }),
  createLayer("roster", {
    id: `roster-${side}`,
    side,
    look: "tiles",
    ...place([426, y, 1404, 424]),
    row: PAPER,
    captain_color: INK,
    style: { ...TEXT_STYLE, size: 28, weight: 600, color: INK }
  })
];

const ROSTERS: CastScene = {
  background: "event-plate",
  backdrop: "dusk",
  layers: [
    plain("round", "{round}, {format}", [90, 44, 1740, 50], 36, { color: WHITE, shadow: true, ...center }),
    ...team("a", 116),
    ...team("b", 584),
    banner([440, 850, 1100, 150])
  ]
};

const MATCH: CastScene = {
  background: null,
  backdrop: null,
  layers: [
    shape("plate", [238, 22, 1444, 88], { fill: PLATE, radius: 12 }),
    shape("score-back-a", [668, 22, 92, 82], { fill: "a-dark" }),
    shape("score-back-b", [1160, 22, 92, 82], { fill: "b-dark" }),
    shape("line-a", [250, 104, 510, 6], { fill: "a-fill" }),
    shape("line-b", [1160, 104, 510, 6], { fill: "b-fill" }),
    wide("name-a", "{team_a}", [264, 29, 292, 68], 34, {}, { wrap: true }),
    bans("bans-a", "a", [566, 30, 94, 66]),
    wide("score-a", "{score_a}", [668, 22, 92, 80], 52, { color: "a", ...center }),
    createLayer("series", {
      id: "maps",
      ...place([760, 22, 400, 50]),
      gap: 3,
      style: { ...TEXT_STYLE, size: 23 }
    }),
    plain("info", "{round}, {format}", [772, 75, 376, 30], 21, center),
    wide("score-b", "{score_b}", [1160, 22, 92, 80], 52, { color: "b", ...center }),
    bans("bans-b", "b", [1260, 30, 94, 66]),
    wide("name-b", "{team_b}", [1364, 29, 292, 68], 34, right, { wrap: true }),
    banner([70, 838, 1100, 150])
  ]
};

/** Both teams on one plate over the scene, the score in the middle. */
const heading = [
  shape("plate", [90, 48, 1740, 128], { fill: PLATE }),
  shape("line-a", [90, 176, 870, 8], { fill: "a-fill" }),
  shape("line-b", [960, 176, 870, 8], { fill: "b-fill" }),
  wide("name-a", "{team_a}", [126, 48, 560, 128], 58),
  wide("score-a", "{score_a}", [700, 48, 180, 128], 92, { color: "a", ...right }),
  wide("colon", ":", [880, 44, 160, 128], 80, { color: "#ffffff73", ...center }),
  wide("score-b", "{score_b}", [1040, 48, 180, 128], 92, { color: "b" }),
  wide("name-b", "{team_b}", [1234, 48, 560, 128], 58, right)
];

const BANS: CastScene = {
  background: "event-plate",
  backdrop: "dusk",
  layers: [
    ...heading,
    createLayer("board", {
      id: "maps",
      ...place([90, 208, 1740, 640]),
      gap: 12,
      style: { ...TEXT_STYLE, ...WIDE, size: 26, color: "event-body" }
    }),
    shape("turn-plate", [90, 872, 1740, 136], { fill: PLATE }),
    wide("time-a", "{turn_time_a}", [126, 872, 250, 136], 84, { color: "a" }),
    plain("turn-a", "{turn_a}", [392, 872, 540, 136], 42, { color: "a", weight: 700 }),
    plain("last-a", "{last_a}", [126, 872, 740, 136], 38, { color: "a" }),
    wide("time-b", "{turn_time_b}", [1544, 872, 250, 136], 84, { color: "b", ...right }),
    plain("turn-b", "{turn_b}", [988, 872, 540, 136], 42, { color: "b", weight: 700, ...right }),
    plain("last-b", "{last_b}", [1054, 872, 740, 136], 38, { color: "b", ...right }),
    banner([90, 208, 1740, 160], "center")
  ]
};

const RESULT: CastScene = {
  background: "event-plate",
  backdrop: "dusk",
  layers: [
    shape("field", [90, 64, 780, 476], { fill: "focus-fill" }),
    picture("map", "result_map", [90, 64, 780, 476], {}, { gray: true, opacity: 0.5 }),
    shape("shade", [90, 64, 780, 476], { fill: "focus-plate", fill_to: "transparent" }, { opacity: 0.75 }),
    plain("title", "{result_title}", [130, 92, 700, 48], 34, { color: WHITE }),
    wide("winner", "{winner}", [128, 146, 704, 110], 84),
    wide("score", "{result_score}", [128, 268, 704, 240], 220),
    createLayer("mvp", {
      id: "mvp",
      ...place([90, 564, 780, 420]),
      fill: PLATE,
      style: { ...TEXT_STYLE, ...WIDE, size: 62 }
    }),
    // The teams' names stand between the rows: on the sun itself they would be lost.
    shape("table", [894, 64, 936, 920], { fill: PLATE }),
    createLayer("result", {
      id: "result",
      ...place([920, 72, 884, 904]),
      row: "#ffffff14",
      style: { ...TEXT_STYLE, size: 33, weight: 600 }
    }),
    banner([90, 838, 780, 150])
  ]
};

const BRACKET: CastScene = {
  background: "event-plate",
  backdrop: "dusk",
  layers: [
    // The tournament's own top: the halves in the teams' colours lie over it while a match is on air.
    shape("top", [60, 40, 1800, 150], { fill: PLATE }),
    picture("logo", "tournament_logo", [84, 60, 110, 110], { radius: 18 }),
    wide("tournament", "{tournament}", [222, 56, 1200, 74], 52, { uppercase: false }),
    plain("stage", "{stage}", [222, 128, 1200, 40], 30),
    shape("half-a", [60, 40, 900, 144], { fill: "a-plate" }),
    shape("half-b", [960, 40, 900, 144], { fill: "b-plate" }),
    shape("line-a", [60, 184, 900, 8], { fill: "a-fill" }),
    shape("line-b", [960, 184, 900, 8], { fill: "b-fill" }),
    wide("name-a", "{team_a}", [96, 40, 640, 96], 56),
    wide("score-a", "{score_a}", [750, 40, 180, 144], 104, { color: "a", ...right }),
    plain("event", "{tournament}", [96, 128, 640, 40], 26, { color: "a-body" }),
    wide("name-b", "{team_b}", [1184, 40, 640, 96], 56, right),
    wide("score-b", "{score_b}", [990, 40, 180, 144], 104, { color: "b" }),
    plain("round", "{round}, {format}", [1184, 128, 640, 40], 26, { color: "b-body", ...right }),
    createLayer("bracket", {
      id: "bracket",
      ...place([60, 222, 1800, 818]),
      card: "#120b10",
      strip: null,
      rounds_color: WHITE
    }),
    banner([60, 850, 1100, 150])
  ]
};

const DRAFT: CastScene = {
  background: "event-plate",
  backdrop: "dusk",
  layers: [
    shape("back", [90, 64, 1080, 952], { fill: "focus-fill", fill_to: "focus-plate", angle: 180 }),
    picture("hero-1", "pick_hero_1", [90, 64, 540, 580], { fade: "bottom", fade_size: 47 }, { focus_y: 10 }),
    picture("hero-2", "pick_hero_2", [630, 64, 540, 580], { fade: "bottom", fade_size: 47 }, { focus_y: 10 }),
    wide("first", "{draft_first}", [130, 660, 1000, 150], 60, {}, { wrap: true }),
    plain("by", "{draft_by}", [130, 622, 1000, 54], 40, { color: "focus", weight: 700 }),
    wide("player", "{draft_player}", [128, 682, 1002, 150], 116),
    picture("role-icon", "pick_role", [130, 862, 52, 52], {}, { fit: "contain" }),
    plain("role", "{draft_role}", [202, 858, 920, 60], 42, { color: WHITE, weight: 700 }),
    plain("fact", "{draft_fact}", [130, 926, 1000, 50], 34, { color: "focus-soft" }),
    wide("title", "{draft_title}", [1230, 66, 600, 50], 30),
    plain("list", "{draft_list}", [1230, 122, 600, 40], 28),
    createLayer("picks", { id: "picks", ...place([1230, 182, 600, 540]), row: PLATE }),
    text("turn-plate", "{draft_turn}", [1230, 752, 600, 264], "transparent", {}, { box: shape("t", [0, 0, 1, 1], { fill: "event-fill" }).box }),
    plain("turn", "{draft_turn}", [1264, 772, 532, 60], 34, { color: "event-ink", weight: 700 }),
    wide("time", "{draft_time}", [1262, 832, 536, 160], 128, { color: "event-ink" }),
    banner([90, 850, 1080, 150])
  ]
};

export const SUNSET: Record<CastSceneKey, CastScene> = {
  match: MATCH,
  rosters: ROSTERS,
  bans: BANS,
  result: RESULT,
  bracket: BRACKET,
  draft: DRAFT,
  casters: CASTERS,
  teams: TEAMS,
  soon: SOON,
  pause: PAUSE
};
