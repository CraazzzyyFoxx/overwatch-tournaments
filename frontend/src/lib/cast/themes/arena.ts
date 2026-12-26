import { createLayer, picture, place, right, shape, text, TEXT_STYLE, type Rect } from "@/lib/cast/layer-factory";
import type { CastBox, CastScene, CastSceneKey, CastSide, CastTextLayer, CastTextStyle } from "@/types/cast.types";

/** The dark of the hall, and what stands in it. */
const HALL = "#05060a";
const PLATE = "#0b0c14f0";
const WHITE = "#ffffff";
const FAINT = "#ffffffc4";

const center = { align: "center" } as const;
/** The boxes a glossy floor shows upside down. */
const mirrored: CastBox = shape("mirror", [0, 0, 1, 1], { mirror: true }).box;
const big = (
  id: string,
  value: string,
  rect: Rect,
  size: number,
  style: Partial<CastTextStyle> = {},
  rest: Partial<CastTextLayer> = {}
) => text(id, value, rect, style.color ?? WHITE, { size, weight: 900, spacing: -Math.round(size * 0.02), ...style }, rest);
const plain = (id: string, value: string, rect: Rect, size: number, style: Partial<CastTextStyle> = {}) =>
  text(id, value, rect, style.color ?? FAINT, { size, weight: 600, ...style });

const banner = (rect: Rect, align: CastTextStyle["align"] = "left") =>
  createLayer("banner", { id: "banner", ...place(rect), style: { ...TEXT_STYLE, size: 62, weight: 900, spacing: -2, align } });

/** On the floor: the match on the left, the tournament on the right. */
const footer = (label: string) => [
  plain("next-label", label, [90, 906, 860, 42], 32),
  big("next", "{next_pair}", [90, 948, 860, 66], 52),
  plain("community", "{community}", [970, 906, 860, 42], 32, right),
  big("tournament", "{tournament}", [970, 948, 860, 66], 52, right)
];

const SOON: CastScene = {
  background: HALL,
  backdrop: "beams",
  layers: [
    picture("logo", "community_logo", [900, 70, 120, 120], { radius: 26 }),
    big("title", "{soon}", [90, 216, 1740, 100], 88, center),
    big("timer", "{countdown}", [260, 324, 1400, 450], 440, { glow: true, ...center }, { box: mirrored }),
    ...footer("{first_label}"),
    banner([510, 780, 900, 110], "center")
  ]
};

const PAUSE: CastScene = {
  background: HALL,
  backdrop: "beams",
  layers: [
    picture("logo", "community_logo", [900, 70, 120, 120], { radius: 26 }),
    big("back-in", "{back_in}", [90, 216, 1740, 100], 88, center),
    big("timer", "{timer}", [260, 324, 1400, 450], 440, { glow: true, ...center }, { box: mirrored }),
    ...footer("{next_label}"),
    banner([510, 780, 900, 110], "center")
  ]
};

const CASTERS: CastScene = {
  background: HALL,
  backdrop: "beams",
  layers: [
    big("title", "{casters_title}", [90, 92, 1740, 104], 92, center),
    createLayer("casters", {
      id: "casters",
      look: "slants",
      ...place([130, 244, 1660, 520]),
      gap: 20,
      row: null,
      style: { ...TEXT_STYLE, size: 72, weight: 900, spacing: -3 },
      box: mirrored
    }),
    plain("next", "{next_label}: {next_pair}", [90, 944, 1740, 56], 40, { color: WHITE, ...center }),
    banner([90, 860, 1100, 150])
  ]
};

const TEAMS: CastScene = {
  background: HALL,
  backdrop: "beams",
  layers: [
    createLayer("teams", {
      id: "teams",
      look: "flags",
      ...place([68, -8, 1784, 850]),
      gap: 16,
      row: "event-fill",
      row_color: "event-ink",
      style: { ...TEXT_STYLE, size: 84, weight: 900, spacing: -4, color: "event-ink" }
    }),
    big("title", "{teams_title}", [68, 904, 900, 116], 104),
    plain("community", "{community}", [990, 906, 862, 42], 32, right),
    big("tournament", "{tournament}", [990, 948, 862, 66], 52, right),
    banner([68, 860, 1100, 150])
  ]
};

const roster = (side: CastSide, x: number) =>
  createLayer("roster", {
    id: `roster-${side}`,
    side,
    look: "slants",
    ...place([x, 372, 900, 500]),
    gap: 8,
    captain_color: WHITE,
    style: { ...TEXT_STYLE, size: 25, weight: 700 },
    box: mirrored
  });

const ROSTERS: CastScene = {
  background: HALL,
  backdrop: "beams-teams",
  layers: [
    plain("round", "{round}, {format}", [76, 56, 860, 46], 34, { color: WHITE }),
    plain("map", "{map_number}, {map}", [984, 56, 860, 46], 34, { color: WHITE, ...right }),
    big("name-a", "{team_a}", [70, 130, 640, 220], 144, { color: "a-body" }, { wrap: true }),
    // The beam between the sides runs through the gap of the score.
    big("score-a", "{score_a}", [724, 116, 240, 240], 240, { color: "a-body", ...right }),
    big("score-b", "{score_b}", [1078, 116, 220, 240], 240, { color: "b-body" }),
    big("name-b", "{team_b}", [1310, 130, 540, 220], 144, { color: "b-body", ...right }, { wrap: true }),
    roster("a", 50),
    roster("b", 970),
    banner([70, 890, 1100, 150])
  ]
};

const slanted = (id: string, rect: Rect, box: Partial<CastBox>) => shape(id, rect, { lean: "both", ...box });

const MATCH: CastScene = {
  background: null,
  backdrop: null,
  layers: [
    slanted("back-a", [150, 0, 412, 108], { fill: "a-dark", fill_to: "a-fill" }),
    slanted("bans-back-a", [538, 0, 158, 108], { fill: PLATE }),
    slanted("score-back-a", [672, 0, 140, 108], { fill: "a-body" }),
    slanted("center", [788, 0, 368, 108], { fill: PLATE }),
    slanted("score-back-b", [1132, 0, 140, 108], { fill: "b-body" }),
    slanted("bans-back-b", [1248, 0, 158, 108], { fill: PLATE }),
    slanted("back-b", [1382, 0, 412, 108], { fill: "b-fill", fill_to: "b-dark" }),
    big("name-a", "{team_a}", [184, 0, 344, 106], 50, center, { wrap: true }),
    createLayer("bans", { id: "bans-a", side: "a", color: "a", lean: true, ...place([558, 14, 116, 80]) }),
    big("score-a", "{score_a}", [682, 0, 120, 106], 84, { color: HALL, ...center }),
    createLayer("series", {
      id: "maps",
      ...place([808, 8, 334, 54]),
      gap: -6,
      lean: true,
      style: { ...TEXT_STYLE, size: 22 }
    }),
    plain("info", "{round}, {format}", [804, 68, 326, 32], 21, center),
    big("score-b", "{score_b}", [1142, 0, 120, 106], 84, { color: HALL, ...center }),
    createLayer("bans", { id: "bans-b", side: "b", color: "b", lean: true, ...place([1268, 14, 116, 80]) }),
    big("name-b", "{team_b}", [1416, 0, 344, 106], 50, center, { wrap: true }),
    banner([60, 838, 1100, 160])
  ]
};

const BANS: CastScene = {
  background: HALL,
  backdrop: "beams-teams",
  layers: [
    big("name-a", "{team_a}", [70, 40, 680, 170], 120, { color: "a-body" }, { wrap: true }),
    big("score-a", "{score_a}", [770, 30, 220, 190], 190, { color: "a-body", ...right }),
    big("score-b", "{score_b}", [1094, 30, 200, 190], 190, { color: "b-body" }),
    big("name-b", "{team_b}", [1310, 40, 540, 170], 120, { color: "b-body", ...right }, { wrap: true }),
    createLayer("board", {
      id: "maps",
      ...place([60, 236, 1800, 600]),
      gap: -96,
      lean: true,
      style: { ...TEXT_STYLE, size: 34, weight: 900, color: "event-body" }
    }),
    big("time-a", "{turn_time_a}", [70, 906, 230, 104], 100, { color: "a" }),
    plain("turn-a", "{turn_a}", [320, 906, 620, 104], 44, { color: "a", weight: 700 }),
    plain("last-a", "{last_a}", [70, 906, 760, 104], 38, { color: "a" }),
    big("time-b", "{turn_time_b}", [1620, 906, 230, 104], 100, { color: "b", ...right }),
    plain("turn-b", "{turn_b}", [980, 906, 620, 104], 44, { color: "b", weight: 700, ...right }),
    plain("last-b", "{last_b}", [1090, 906, 760, 104], 38, { color: "b", ...right }),
    banner([360, 860, 1200, 160], "center")
  ]
};

const RESULT: CastScene = {
  background: HALL,
  backdrop: "beams",
  layers: [
    plain("title", "{result_title}", [76, 60, 780, 50], 36, { color: WHITE }),
    big("winner", "{winner}", [70, 112, 790, 150], 134, { color: "focus-body" }),
    big("score", "{result_score}", [66, 256, 790, 280], 280, { color: "focus-body" }),
    createLayer("mvp", {
      id: "mvp",
      ...place([70, 560, 780, 400]),
      style: { ...TEXT_STYLE, size: 78, weight: 900, spacing: -3 },
      box: mirrored
    }),
    createLayer("result", {
      id: "result",
      ...place([910, 52, 950, 950]),
      row: PLATE,
      style: { ...TEXT_STYLE, size: 34, weight: 600 }
    }),
    banner([70, 820, 780, 160])
  ]
};

const BRACKET: CastScene = {
  background: HALL,
  backdrop: "beams",
  layers: [
    picture("logo", "tournament_logo", [60, 46, 120, 120], { radius: 26 }),
    big("tournament", "{tournament}", [212, 44, 1300, 76], 68),
    plain("stage", "{stage}", [212, 122, 1300, 42], 30),
    // Lies over the tournament's own top while a match is on air.
    shape("half-a", [0, 0, 978, 190], { fill: "a-dark", fill_to: "a-fill", lean: "right" }),
    shape("half-b", [942, 0, 978, 190], { fill: "b-fill", fill_to: "b-dark", lean: "left" }),
    shape("shade-a", [0, 0, 978, 190], { fill: "a-plate", fill_to: "transparent", lean: "right" }),
    shape("shade-b", [942, 0, 978, 190], { fill: "transparent", fill_to: "b-plate", lean: "left" }),
    big("name-a", "{team_a}", [70, 22, 640, 104], 88),
    big("score-a", "{score_a}", [726, 14, 190, 160], 150, right),
    plain("event", "{tournament}", [72, 130, 640, 40], 28, { color: "a-body" }),
    big("name-b", "{team_b}", [1210, 22, 640, 104], 88, right),
    big("score-b", "{score_b}", [1004, 14, 190, 160], 150),
    plain("round", "{round}, {format}", [1208, 130, 640, 40], 28, { color: "b-body", ...right }),
    createLayer("bracket", { id: "bracket", ...place([60, 218, 1800, 822]), card: "#0b0c14", strip: null }),
    banner([60, 850, 1100, 160])
  ]
};

const DRAFT: CastScene = {
  background: HALL,
  backdrop: "beams",
  layers: [
    shape("back", [0, 0, 1240, 1080], { fill: "focus-fill", fill_to: "focus-plate", angle: 180, lean: "right" }),
    picture("hero-1", "pick_hero_1", [0, 0, 600, 640], { fade: "bottom", fade_size: 47 }, { focus_y: 10 }),
    picture("hero-2", "pick_hero_2", [560, 0, 660, 640], { fade: "bottom", fade_size: 47, lean: "right" }, { focus_y: 10 }),
    big("first", "{draft_first}", [70, 676, 920, 180], 90, {}, { wrap: true }),
    plain("by", "{draft_by}", [70, 612, 940, 58], 46, { color: "focus", weight: 700 }),
    big("player", "{draft_player}", [64, 668, 950, 190], 170),
    picture("role-icon", "pick_role", [70, 886, 56, 56], {}, { fit: "contain" }),
    plain("role", "{draft_role}", [150, 884, 830, 60], 46, { color: WHITE, weight: 700 }),
    plain("fact", "{draft_fact}", [70, 960, 900, 50], 36, { color: "focus-soft" }),
    big("title", "{draft_title}", [1290, 58, 570, 54], 40),
    plain("list", "{draft_list}", [1290, 120, 570, 40], 28),
    createLayer("picks", { id: "picks", ...place([1290, 184, 570, 520]), row: PLATE }),
    plain("turn", "{draft_turn}", [1290, 760, 570, 60], 36, { color: WHITE, weight: 700 }),
    big("time", "{draft_time}", [1284, 812, 576, 170], 164, { glow: true }),
    banner([60, 850, 1100, 160])
  ]
};

export const ARENA: Record<CastSceneKey, CastScene> = {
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
