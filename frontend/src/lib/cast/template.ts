import { bans, createLayer, NIGHT, picture, place, right, shape, text, TEXT_STYLE, type Rect } from "@/lib/cast/layer-factory";
import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import { DRAFT } from "@/lib/cast/template-draft";
import { RESULT } from "@/lib/cast/template-result";
import { CASTERS, SOON, TEAMS } from "@/lib/cast/template-show";
import { THEME_SCENES } from "@/lib/cast/themes";
import type {
  CastBannerLayer,
  CastScene,
  CastSceneKey,
  CastStyleDocument,
  CastTextStyle,
  CastThemeKey,
  StoredCastStyleDocument
} from "@/types/cast.types";

const LOWER_LEFT = [60, 800, 1300, 190] as const;

/** Where the plate comes in: over whatever the scene can do without for a few seconds, never its score or a clock. */
const BANNER_PLACES: Record<CastSceneKey, readonly [...Rect, align?: CastTextStyle["align"]]> = {
  match: LOWER_LEFT,
  // Above the names it may be about, between the two headings.
  rosters: [540, 36, 1090, 170, "center"],
  // Over the pictures of the maps: everything else there is words.
  bans: [80, 262, 1760, 180, "center"],
  // Between the score and the best player.
  result: [60, 452, 800, 140],
  bracket: LOWER_LEFT,
  // Under the player's name, left of the clock.
  draft: [60, 850, 1140, 190],
  casters: [60, 850, 1300, 190],
  teams: [60, 850, 1300, 190],
  // Over the cover, beside the first match.
  soon: [760, 830, 1100, 190, "right"],
  // Over the cover, beside the next match.
  pause: [760, 830, 1100, 190, "right"]
};

/** The plate where it stands in the platform's own scene. */
export function createBanner(id: string, scene: CastSceneKey): CastBannerLayer {
  const [x, y, w, h, align = "left"] = BANNER_PLACES[scene];
  const layer = createLayer("banner", { id, x, y, w, h });
  return { ...layer, style: { ...layer.style, align } };
}

const MATCH: CastScene = {
  background: null,
  backdrop: null,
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
    }),
    createBanner("banner", "match")
  ]
};

const ROSTERS: CastScene = {
  background: NIGHT,
  backdrop: null,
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
    }),
    createBanner("banner", "rosters")
  ]
};

const BANS: CastScene = {
  background: NIGHT,
  backdrop: null,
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
    text("last-b", "{last_b}", [1140, 966, 700, 49], "b", { size: 38, weight: 600, ...right }),
    createBanner("banner", "bans")
  ]
};

const BRACKET: CastScene = {
  background: NIGHT,
  backdrop: null,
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
    createLayer("bracket", { id: "bracket", ...place([60, 240, 1800, 810]) }),
    createBanner("banner", "bracket")
  ]
};

const PAUSE: CastScene = {
  background: "event-plate",
  backdrop: null,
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
    text("next-team-b", "{next_team_b}", [80, 890, 590, 74], "event", { size: 66, weight: 900, spacing: -2 }),
    createBanner("banner", "pause")
  ]
};

const plain: Omit<CastStyleDocument, "scenes"> = {
  version: 1,
  theme: null,
  colors: { a: null, b: null, event: null },
  motion: true,
  transition: { asset_id: null, switch_ms: 750 }
};

const withBanner = (scene: CastScene, key: CastSceneKey): CastScene => ({
  ...scene,
  layers: [...scene.layers, createBanner("banner", key)]
});

/** What a community without a style of its own broadcasts, and the sample new styles start from. */
export const TEMPLATE_DOCUMENT: CastStyleDocument = {
  ...plain,
  scenes: {
    match: MATCH,
    rosters: ROSTERS,
    bans: BANS,
    result: withBanner(RESULT, "result"),
    bracket: BRACKET,
    draft: withBanner(DRAFT, "draft"),
    casters: withBanner(CASTERS, "casters"),
    teams: withBanner(TEAMS, "teams"),
    soon: withBanner(SOON, "soon"),
    pause: PAUSE
  }
};

/** A theme as a tournament wears it, and what a style made from it starts with; `null` is the platform's sample. */
export const themeDocument = (theme: CastThemeKey | null): CastStyleDocument =>
  theme === null ? TEMPLATE_DOCUMENT : { ...plain, theme, scenes: THEME_SCENES[theme] };

/** A stored style with what it was saved without: a scene it does not have is drawn as its theme draws it. */
export function completeDocument({ scenes, ...stored }: StoredCastStyleDocument): CastStyleDocument {
  const document = { ...plain, ...stored };
  const own = themeDocument(document.theme).scenes;
  return {
    ...document,
    scenes: Object.fromEntries(CAST_SCENE_KEYS.map((key) => [key, scenes[key] ?? own[key]])) as CastStyleDocument["scenes"]
  };
}

/** The other way round: a scene nobody changed is left to the theme, and gets better with it. */
export function storedDocument({ scenes, ...document }: CastStyleDocument): StoredCastStyleDocument {
  const own = themeDocument(document.theme).scenes;
  return {
    ...document,
    scenes: Object.fromEntries(CAST_SCENE_KEYS.map((key) => [key, scenes[key] === own[key] ? null : scenes[key]]))
  };
}

const blank = (background: CastScene["background"]): CastScene => ({ background, backdrop: null, layers: [] });

export const BLANK_DOCUMENT: CastStyleDocument = {
  ...plain,
  scenes: {
    match: blank(null),
    rosters: blank("event-plate"),
    bans: blank("event-plate"),
    result: blank("event-plate"),
    bracket: blank("event-plate"),
    draft: blank("event-plate"),
    casters: blank("event-plate"),
    teams: blank("event-plate"),
    soon: blank("event-plate"),
    pause: blank("event-plate")
  }
};
